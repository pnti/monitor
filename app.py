import uuid
import os
import random
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from flask import Flask, render_template, request, jsonify, abort, session, redirect, url_for

app = Flask(__name__)
app.secret_key = os.environ.get('SECRET_KEY') or os.urandom(24)

TEACHER_PASSWORD = os.environ.get('TEACHER_PASSWORD', 'rabarbar')

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, 'lekcja.db')

STUDENTS = {
    f'192.169.0.{i}': f'Stanowisko {i - 100}' for i in range(101, 119)
}
STUDENTS['192.169.0.201'] = 'Nauczyciel (Lokalnie)'
STUDENTS['127.0.0.1'] = 'Nauczyciel (Test)'


@contextmanager
def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def parse_task_map(task_map_str):
    if not task_map_str:
        return []
    return [int(x) for x in task_map_str.split(',') if x.strip().isdigit()]


def get_config(conn, key, default=''):
    row = conn.execute("SELECT value FROM lesson_config WHERE key = ?", (key,)).fetchone()
    return row['value'] if row else default


def set_config(conn, key, value):
    conn.execute("INSERT OR REPLACE INTO lesson_config (key, value) VALUES (?, ?)", (key, str(value)))


def get_current_total_tasks(conn):
    lesson_started = get_config(conn, 'lesson_started', '0') == '1'
    if not lesson_started:
        return 0

    stored = get_config(conn, 'current_total_tasks', '0')
    if stored.isdigit() and int(stored) > 0:
        return int(stored)

    active_map = parse_task_map(get_config(conn, 'active_task_map', ''))
    if active_map:
        return len(active_map)

    row = conn.execute("SELECT task_map FROM student_state WHERE task_map != '' LIMIT 1").fetchone()
    if row:
        return len(parse_task_map(row['task_map']))

    return 0


def ensure_column(conn, table_name, column_name, column_def):
    cols = {row['name'] for row in conn.execute(f"PRAGMA table_info({table_name})").fetchall()}
    if column_name not in cols:
        conn.execute(f"ALTER TABLE {table_name} ADD COLUMN {column_name} {column_def}")


def format_task_set_label(selected_tag):
    return selected_tag if selected_tag else "wszystkie"


def merge_task_set_label(existing_label, selected_tag):
    add_label = format_task_set_label(selected_tag)
    old = (existing_label or '').strip()
    if not old:
        return add_label
    parts = [p.strip() for p in old.split('+') if p.strip()]
    if add_label not in parts:
        parts.append(add_label)
    return " + ".join(parts)


def get_task_ids_for_tag(conn, selected_tag):
    if selected_tag:
        cursor = conn.execute("""
            SELECT t.id FROM tasks t
            JOIN task_tags tt ON t.id = tt.task_id
            JOIN tags tg ON tt.tag_id = tg.id
            WHERE tg.tag_name = ?
            ORDER BY t.id ASC
        """, (selected_tag,))
    else:
        cursor = conn.execute("SELECT id FROM tasks ORDER BY id ASC")
    return [row['id'] for row in cursor.fetchall()]


def parse_bool_flag(raw_value):
    return raw_value is True or str(raw_value).lower() in ('true', '1', 'on', 'yes')


def migrate_solutions_history_fk(conn):
    """Aktualizuje starszy schemat submitted_solutions_history do ON DELETE SET NULL."""
    fk_rows = conn.execute("PRAGMA foreign_key_list(submitted_solutions_history)").fetchall()
    needs_migration = any(row['table'] == 'tasks' and row['on_delete'].upper() != 'SET NULL' for row in fk_rows)
    if not needs_migration:
        return

    conn.execute("PRAGMA foreign_keys = OFF;")
    try:
        conn.execute("ALTER TABLE submitted_solutions_history RENAME TO submitted_solutions_history_old")
        conn.execute("""
            CREATE TABLE submitted_solutions_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                student_name TEXT NOT NULL,
                ip TEXT NOT NULL,
                task_id INTEGER,
                task_text TEXT NOT NULL,
                accepted_code TEXT NOT NULL,
                submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
            )
        """)
        conn.execute("""
            INSERT INTO submitted_solutions_history (id, student_name, ip, task_id, task_text, accepted_code, submitted_at)
            SELECT id, student_name, ip, task_id, task_text, accepted_code, submitted_at
            FROM submitted_solutions_history_old
        """)
        conn.execute("DROP TABLE submitted_solutions_history_old")
    finally:
        conn.execute("PRAGMA foreign_keys = ON;")


def init_db():
    """Inicjalizuje strukturę relacyjną bazy danych i dodaje dane startowe."""
    with get_db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS allowed_users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                full_name TEXT NOT NULL,
                alias TEXT UNIQUE
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_text TEXT NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS tags (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tag_name TEXT NOT NULL UNIQUE
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS task_tags (
                task_id INTEGER,
                tag_id INTEGER,
                PRIMARY KEY (task_id, tag_id),
                FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
                FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS lesson_config (
                key TEXT PRIMARY KEY,
                value TEXT
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS student_state (
                ip TEXT PRIMARY KEY,
                student_name TEXT DEFAULT '',
                current_step INTEGER DEFAULT 0,
                task_uuid TEXT NOT NULL,
                progress BOOLEAN DEFAULT 0,
                help_requested BOOLEAN DEFAULT 0,
                submitted_code TEXT DEFAULT '',
                rejection_message TEXT DEFAULT '',
                task_map TEXT DEFAULT '',
                task_set_label TEXT DEFAULT ''
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS submitted_solutions_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                student_name TEXT NOT NULL,
                ip TEXT NOT NULL,
                task_id INTEGER,
                task_text TEXT NOT NULL,
                accepted_code TEXT NOT NULL,
                submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
            )
        """)
        migrate_solutions_history_fk(conn)

        conn.execute("""
            CREATE TABLE IF NOT EXISTS lesson_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS lesson_history_states (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                lesson_id INTEGER,
                ip TEXT NOT NULL,
                student_name TEXT NOT NULL,
                current_step INTEGER NOT NULL,
                task_uuid TEXT NOT NULL,
                progress BOOLEAN NOT NULL,
                help_requested BOOLEAN NOT NULL,
                submitted_code TEXT NOT NULL,
                rejection_message TEXT NOT NULL,
                task_map TEXT NOT NULL,
                task_set_label TEXT DEFAULT '',
                FOREIGN KEY (lesson_id) REFERENCES lesson_history(id) ON DELETE CASCADE
            )
        """)

        conn.execute("INSERT OR IGNORE INTO lesson_config (key, value) VALUES ('lesson_started', '0')")
        conn.execute("INSERT OR IGNORE INTO lesson_config (key, value) VALUES ('submissions_allowed', '1')")
        conn.execute("INSERT OR IGNORE INTO lesson_config (key, value) VALUES ('active_task_map', '')")
        conn.execute("INSERT OR IGNORE INTO lesson_config (key, value) VALUES ('current_total_tasks', '0')")
        ensure_column(conn, 'student_state', 'task_set_label', "TEXT DEFAULT ''")
        ensure_column(conn, 'lesson_history_states', 'task_set_label', "TEXT DEFAULT ''")

        conn.execute("INSERT OR IGNORE INTO lesson_config (key, value) VALUES ('shuffle_mode', '0')")
        conn.execute("INSERT OR IGNORE INTO lesson_config (key, value) VALUES ('active_task_set_label', '')")

        if conn.execute("SELECT COUNT(*) FROM allowed_users").fetchone()[0] == 0:
            conn.execute("INSERT INTO allowed_users (full_name, alias) VALUES ('Jan Kowalski', 'jkowal')")
            conn.execute("INSERT INTO allowed_users (full_name, alias) VALUES ('Anna Nowak', 'anowak')")

        if conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0] == 0:
            cursor = conn.execute("INSERT INTO tags (tag_name) VALUES ('podstawy')")
            id_podstawy = cursor.lastrowid

            cursor = conn.execute("INSERT INTO tags (tag_name) VALUES ('pętle')")
            id_petle = cursor.lastrowid

            cursor = conn.execute("INSERT INTO tags (tag_name) VALUES ('funkcje')")
            id_funkcje = cursor.lastrowid

            cursor = conn.execute("INSERT INTO tasks (task_text) VALUES ('Zadanie 1: Napisz program w Pythonie, który wypisze na ekranie tekst Hello World.')")
            id_zad1 = cursor.lastrowid

            cursor = conn.execute("INSERT INTO tasks (task_text) VALUES ('Zadanie 2: Napisz pętlę for wyświetlającą liczby od 1 do 10.')")
            id_zad2 = cursor.lastrowid

            cursor = conn.execute("INSERT INTO tasks (task_text) VALUES ('Zadanie 3: Stwórz funkcję obliczającą pole trójkąta.')")
            id_zad3 = cursor.lastrowid

            conn.execute("INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?)", (id_zad1, id_podstawy))
            conn.execute("INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?)", (id_zad2, id_petle))
            conn.execute("INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?)", (id_zad3, id_funkcje))
            conn.execute("INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?)", (id_zad3, id_podstawy))


def check_ip_permission():
    client_ip = request.remote_addr
    if client_ip not in STUDENTS:
        abort(403)


def is_teacher_logged_in():
    return session.get('logged_in') is True


@app.route('/')
def index():
    check_ip_permission()
    client_ip = request.remote_addr
    station_name = STUDENTS.get(client_ip)
    error_msg = request.args.get('error', '')

    with get_db() as conn:
        student = conn.execute("SELECT * FROM student_state WHERE ip = ?", (client_ip,)).fetchone()
        lesson_started = get_config(conn, 'lesson_started', '0') == '1'
        submissions_allowed = get_config(conn, 'submissions_allowed', '1') == '1'

        if not student or not student['student_name']:
            return render_template('register.html', station=station_name, error=error_msg)

        if not lesson_started:
            return render_template(
                'student.html',
                name=student['student_name'],
                station=station_name,
                task="Oczekiwanie na rozpoczęcie lekcji przez nauczyciela...",
                task_id="lock",
                rejection_msg="",
                progress=False,
                submissions_allowed=False,
                help_requested=False
            )

        task_step = student['current_step']
        task_ids = parse_task_map(student['task_map'])

        if task_ids:
            if task_step < len(task_ids):
                actual_task_id = task_ids[task_step]
                task_row = conn.execute("SELECT task_text FROM tasks WHERE id = ?", (actual_task_id,)).fetchone()
                current_task_text = task_row['task_text'] if task_row else "Błąd: Nie znaleziono zadania w bazie."
                current_task_id = student['task_uuid']
            else:
                current_task_text = "Gratulacje! Wszystkie zadania z tego bloku zostały wykonane."
                current_task_id = "finished"
        else:
            current_task_text = "Brak przydzielonych zadań dla tej lekcji."
            current_task_id = "lock"

        return render_template(
            'student.html',
            name=student['student_name'],
            station=station_name,
            task=current_task_text,
            task_id=current_task_id,
            rejection_msg=student['rejection_message'],
            progress=bool(student['progress']),
            submissions_allowed=submissions_allowed,
            help_requested=bool(student['help_requested'])
        )


@app.route('/set_name', methods=['POST'])
def set_name():
    check_ip_permission()
    client_ip = request.remote_addr
    entered_name = request.form.get('student_name', '').strip()

    if not entered_name:
        return redirect(url_for('index', error="Pole z nazwą nie może być puste."))

    with get_db() as conn:
        query = """
            SELECT full_name FROM allowed_users
            WHERE LOWER(full_name) = LOWER(?) OR (alias IS NOT NULL AND LOWER(alias) = LOWER(?))
        """
        user_row = conn.execute(query, (entered_name, entered_name)).fetchone()

        if not user_row:
            return redirect(url_for('index', error="Nie odnaleziono podanego imienia/nazwiska ani aliasu na liście uprawnionych."))

        full_name = user_row['full_name']
        lesson_started = get_config(conn, 'lesson_started', '0') == '1'
        shuffle_mode = get_config(conn, 'shuffle_mode', '0') == '1'
        active_task_ids = parse_task_map(get_config(conn, 'active_task_map', '')) if lesson_started else []

        if active_task_ids and shuffle_mode:
            random.shuffle(active_task_ids)
        assigned_map = ",".join(map(str, active_task_ids)) if active_task_ids else ""
        assigned_label = get_config(conn, 'active_task_set_label', '') if assigned_map else ""

        exists = conn.execute("SELECT student_name, task_map FROM student_state WHERE ip = ?", (client_ip,)).fetchone()
        if exists:
            if exists['student_name'] == full_name:
                if lesson_started and not exists['task_map'] and assigned_map:
                    conn.execute(
                        "UPDATE student_state SET task_map = ?, task_set_label = ? WHERE ip = ?",
                        (assigned_map, assigned_label, client_ip)
                    )
            else:
                conn.execute("""
                    UPDATE student_state
                    SET student_name = ?, current_step = 0, task_uuid = ?, progress = 0,
                        help_requested = 0, submitted_code = '', rejection_message = '',
                        task_map = ?, task_set_label = ?
                    WHERE ip = ?
                """, (full_name, str(uuid.uuid4()), assigned_map, assigned_label, client_ip))
        else:
            conn.execute("""
                INSERT INTO student_state (ip, student_name, task_uuid, task_map, task_set_label)
                VALUES (?, ?, ?, ?, ?)
            """, (client_ip, full_name, str(uuid.uuid4()), assigned_map, assigned_label))

    return redirect(url_for('index'))


@app.route('/student_status')
def student_status():
    check_ip_permission()
    client_ip = request.remote_addr

    with get_db() as conn:
        lesson_started = get_config(conn, 'lesson_started', '0') == '1'
        submissions_allowed = get_config(conn, 'submissions_allowed', '1') == '1'
        student = conn.execute("SELECT * FROM student_state WHERE ip = ?", (client_ip,)).fetchone()

        if not student or not student['student_name']:
            return jsonify({
                "task_id": "register",
                "task_text": "Wymagana rejestracja stanowiska.",
                "progress": False,
                "rejection_msg": "",
                "code": "",
                "submissions_allowed": False,
                "help_requested": False
            })

        if not lesson_started:
            return jsonify({
                "task_id": "lock",
                "task_text": "Oczekiwanie na rozpoczęcie lekcji przez nauczyciela...",
                "progress": False,
                "rejection_msg": "",
                "code": "",
                "submissions_allowed": False,
                "help_requested": False
            })

        task_step = student['current_step']
        task_ids = parse_task_map(student['task_map'])

        if task_ids:
            if task_step < len(task_ids):
                actual_task_id = task_ids[task_step]
                task_row = conn.execute("SELECT task_text FROM tasks WHERE id = ?", (actual_task_id,)).fetchone()
                return jsonify({
                    "task_id": student['task_uuid'],
                    "task_text": task_row['task_text'] if task_row else "Błąd: Zadanie usunięte.",
                    "progress": bool(student['progress']),
                    "rejection_msg": student['rejection_message'],
                    "code": student['submitted_code'],
                    "submissions_allowed": submissions_allowed,
                    "help_requested": bool(student['help_requested'])
                })
            else:
                return jsonify({
                    "task_id": "finished",
                    "task_text": "Gratulacje! Wszystkie zadania z tego bloku zostały wykonane.",
                    "progress": False,
                    "rejection_msg": "",
                    "code": "",
                    "submissions_allowed": False,
                    "help_requested": False
                })

        return jsonify({
            "task_id": "lock",
            "task_text": "Brak przydzielonych zadań dla tej lekcji.",
            "progress": False,
            "rejection_msg": "",
            "code": "",
            "submissions_allowed": False,
            "help_requested": False
        })


@app.route('/start_lesson', methods=['POST'])
def start_lesson():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    if request.is_json:
        req_data = request.get_json(silent=True) or {}
        raw_shuffle = req_data.get('shuffle', False)
        selected_tag = str(req_data.get('tag', '')).strip()
    else:
        raw_shuffle = request.form.get('shuffle', 'false')
        selected_tag = request.form.get('tag', '').strip()

    should_shuffle = parse_bool_flag(raw_shuffle)

    with get_db() as conn:
        lesson_already_started = get_config(conn, 'lesson_started', '0') == '1'

        if lesson_already_started:
            set_config(conn, 'submissions_allowed', '1')
            return jsonify({"success": True, "total_tasks": get_current_total_tasks(conn)})

        task_ids = get_task_ids_for_tag(conn, selected_tag)

        if not task_ids:
            msg = f"Brak zadań przypisanych do tagu: '{selected_tag}'" if selected_tag else "Brak zadań w banku zadań."
            return jsonify({"success": False, "message": msg}), 400

        base_map_str = ",".join(map(str, task_ids))
        active_label = format_task_set_label(selected_tag)
        set_config(conn, 'lesson_started', '1')
        set_config(conn, 'submissions_allowed', '1')
        set_config(conn, 'active_task_map', base_map_str)
        set_config(conn, 'active_task_set_label', active_label)
        set_config(conn, 'current_total_tasks', str(len(task_ids)))
        set_config(conn, 'shuffle_mode', '1' if should_shuffle else '0')

        active_students = conn.execute("SELECT ip FROM student_state").fetchall()
        for st in active_students:
            current_set = list(task_ids)
            if should_shuffle:
                random.shuffle(current_set)
            student_task_map = ",".join(map(str, current_set))

            conn.execute("""
                UPDATE student_state
                SET task_map = ?, current_step = 0, task_uuid = ?, progress = 0,
                    help_requested = 0, submitted_code = '', rejection_message = '',
                    task_set_label = ?
                WHERE ip = ?
            """, (student_task_map, str(uuid.uuid4()), active_label, st['ip']))

    return jsonify({"success": True, "total_tasks": len(task_ids)})


@app.route('/stop_lesson', methods=['POST'])
def stop_lesson():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)
    with get_db() as conn:
        set_config(conn, 'submissions_allowed', '0')
    return jsonify({"success": True})

@app.route('/assign_student_tasks', methods=['POST'])
def assign_student_tasks():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    if request.is_json:
        req_data = request.get_json(silent=True) or {}
        student_ip = str(req_data.get('ip', '')).strip()
        selected_tag = str(req_data.get('tag', '')).strip()
        raw_shuffle = req_data.get('shuffle', False)
        mode = str(req_data.get('mode', 'replace')).strip().lower()
    else:
        student_ip = request.form.get('ip', '').strip()
        selected_tag = request.form.get('tag', '').strip()
        raw_shuffle = request.form.get('shuffle', 'false')
        mode = request.form.get('mode', 'replace').strip().lower()

    if not student_ip:
        return jsonify({"success": False, "message": "Nie wskazano stanowiska ucznia."}), 400
    if mode not in ('replace', 'append'):
        return jsonify({"success": False, "message": "Nieprawidłowy tryb przydzielania zestawu."}), 400

    should_shuffle = parse_bool_flag(raw_shuffle)

    with get_db() as conn:
        if get_config(conn, 'lesson_started', '0') != '1':
            return jsonify({"success": False, "message": "Najpierw uruchom lekcję (START)."}), 400

        student = conn.execute("SELECT * FROM student_state WHERE ip = ?", (student_ip,)).fetchone()
        if not student or not student['student_name']:
            return jsonify({"success": False, "message": "Nie znaleziono zalogowanego ucznia dla tego IP."}), 400

        task_ids = get_task_ids_for_tag(conn, selected_tag)
        if not task_ids:
            msg = f"Brak zadań przypisanych do tagu: '{selected_tag}'" if selected_tag else "Brak zadań w banku zadań."
            return jsonify({"success": False, "message": msg}), 400

        if mode == 'replace':
            new_ids = list(task_ids)
            if should_shuffle:
                random.shuffle(new_ids)
            new_map_str = ",".join(map(str, new_ids))
            new_label = format_task_set_label(selected_tag)

            conn.execute("""
                UPDATE student_state
                SET task_map = ?, current_step = 0, task_uuid = ?, progress = 0,
                    help_requested = 0, submitted_code = '', rejection_message = '',
                    task_set_label = ?
                WHERE ip = ?
            """, (new_map_str, str(uuid.uuid4()), new_label, student_ip))

            return jsonify({
                "success": True,
                "mode": "replace",
                "added_count": len(new_ids),
                "total_tasks": len(new_ids),
                "task_set_label": new_label,
                "reset_view": True
            })

        existing_ids = parse_task_map(student['task_map'])
        existing_set = set(existing_ids)
        to_add = [tid for tid in task_ids if tid not in existing_set]
        if not to_add:
            return jsonify({
                "success": False,
                "message": "Wszystkie zadania z wybranego zakresu znajdują się już w zestawie tego ucznia."
            }), 400

        if should_shuffle:
            random.shuffle(to_add)

        combined_ids = existing_ids + to_add
        new_map_str = ",".join(map(str, combined_ids))
        new_label = merge_task_set_label(student['task_set_label'], selected_tag)
        was_finished = (not existing_ids) or (student['current_step'] >= len(existing_ids))

        if was_finished:
            new_step = len(existing_ids)
            conn.execute("""
                UPDATE student_state
                SET task_map = ?, current_step = ?, task_uuid = ?, progress = 0,
                    help_requested = 0, submitted_code = '', rejection_message = '',
                    task_set_label = ?
                WHERE ip = ?
            """, (new_map_str, new_step, str(uuid.uuid4()), new_label, student_ip))
        else:
            conn.execute("""
                UPDATE student_state
                SET task_map = ?, task_set_label = ?
                WHERE ip = ?
            """, (new_map_str, new_label, student_ip))

        return jsonify({
            "success": True,
            "mode": "append",
            "added_count": len(to_add),
            "skipped_duplicates": len(task_ids) - len(to_add),
            "total_tasks": len(combined_ids),
            "task_set_label": new_label,
            "reset_view": was_finished
        })



@app.route('/done', methods=['POST'])
def mark_done():
    check_ip_permission()
    client_ip = request.remote_addr
    code_submission = request.form.get('code', '').strip()

    if not code_submission:
        return jsonify({"success": False, "message": "Pole z kodem nie może być puste."}), 400

    with get_db() as conn:
        lesson_started = get_config(conn, 'lesson_started', '0') == '1'
        submissions_allowed = get_config(conn, 'submissions_allowed', '1') == '1'

        if not lesson_started:
            abort(400)
        if not submissions_allowed:
            abort(403)

        student = conn.execute("SELECT current_step, task_map FROM student_state WHERE ip = ?", (client_ip,)).fetchone()
        if not student:
            abort(403)

        task_ids = parse_task_map(student['task_map'])
        if not task_ids or student['current_step'] >= len(task_ids):
            abort(400)

        conn.execute("""
            UPDATE student_state
            SET progress = 1, help_requested = 0, submitted_code = ?, rejection_message = ''
            WHERE ip = ?
        """, (code_submission, client_ip))

    return "OK", 200


@app.route('/need_help', methods=['POST'])
def need_help():
    check_ip_permission()
    client_ip = request.remote_addr

    with get_db() as conn:
        lesson_started = get_config(conn, 'lesson_started', '0') == '1'
        if not lesson_started:
            abort(400)

        student = conn.execute("SELECT help_requested FROM student_state WHERE ip = ?", (client_ip,)).fetchone()
        if not student:
            abort(403)

        conn.execute("""
            UPDATE student_state
            SET help_requested = NOT help_requested
            WHERE ip = ?
        """, (client_ip,))

        status = conn.execute("SELECT help_requested FROM student_state WHERE ip = ?", (client_ip,)).fetchone()['help_requested']

    return jsonify({"is_helping": bool(status)}), 200


@app.route('/login', methods=['GET', 'POST'])
def login():
    check_ip_permission()
    error = None
    if request.method == 'POST':
        if request.form.get('password') == TEACHER_PASSWORD:
            session['logged_in'] = True
            return redirect(url_for('teacher_view'))
        else:
            error = "Niepoprawne hasło!"
    return render_template('login.html', error=error)


@app.route('/logout')
def logout():
    session.pop('logged_in', None)
    return redirect(url_for('login'))


@app.route('/teacher')
def teacher_view():
    check_ip_permission()
    if not is_teacher_logged_in():
        return redirect(url_for('login'))

    with get_db() as conn:
        lesson_started = get_config(conn, 'lesson_started', '0') == '1'
        submissions_allowed = get_config(conn, 'submissions_allowed', '1') == '1'
        total_tasks = get_current_total_tasks(conn)
        all_tags = conn.execute("SELECT tag_name FROM tags ORDER BY tag_name ASC").fetchall()
        students_list = conn.execute(
            "SELECT ip, student_name FROM student_state WHERE student_name != '' ORDER BY LOWER(student_name), ip"
        ).fetchall()
        students_dict = {row['ip']: row['student_name'] for row in students_list}

    return render_template(
        'teacher.html',
        students=students_dict,
        tags=all_tags,
        total_tasks=total_tasks,
        lesson_started=lesson_started,
        submissions_allowed=submissions_allowed
    )


@app.route('/status')
def get_status():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    with get_db() as conn:
        lesson_started = get_config(conn, 'lesson_started', '0') == '1'
        submissions_allowed = get_config(conn, 'submissions_allowed', '1') == '1'
        dynamic_total_tasks = get_current_total_tasks(conn)
        all_tags = [row['tag_name'] for row in conn.execute("SELECT tag_name FROM tags ORDER BY tag_name ASC").fetchall()]
        students_data = conn.execute(
            "SELECT * FROM student_state WHERE student_name != '' ORDER BY LOWER(student_name), ip"
        ).fetchall()

    progress_dict = {}
    help_dict = {}
    task_numbers = {}
    task_totals = {}
    task_sets = {}
    finished_dict = {}
    names_dict = {}
    codes_dict = {}
    ordered_ips = []

    for row in students_data:
        ip = row['ip']
        ordered_ips.append(ip)
        task_ids = parse_task_map(row['task_map'])
        st_total = len(task_ids)
        is_finished = lesson_started and st_total > 0 and row['current_step'] >= st_total

        progress_dict[ip] = bool(row['progress'])
        help_dict[ip] = bool(row['help_requested'])
        task_totals[ip] = st_total
        task_sets[ip] = row['task_set_label'] or ''
        finished_dict[ip] = is_finished
        task_numbers[ip] = st_total if is_finished else (row['current_step'] + 1 if st_total > 0 else 0)
        names_dict[ip] = row['student_name']
        codes_dict[ip] = row['submitted_code']

    return jsonify({
        "lesson_started": lesson_started,
        "submissions_allowed": submissions_allowed,
        "progress": progress_dict,
        "help": help_dict,
        "task_numbers": task_numbers,
        "task_totals": task_totals,
        "task_sets": task_sets,
        "finished": finished_dict,
        "names": names_dict,
        "codes": codes_dict,
        "ordered_ips": ordered_ips,
        "total_tasks": dynamic_total_tasks,
        "tags": all_tags
    })


@app.route('/accept_task', methods=['POST'])
def accept_task():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)
    student_ip = request.form.get('ip', '').strip()

    with get_db() as conn:
        student = conn.execute("SELECT * FROM student_state WHERE ip = ?", (student_ip,)).fetchone()
        if not student:
            return jsonify({"success": False, "message": "Niepoprawne IP."}), 400

        task_ids = parse_task_map(student['task_map'])
        current_idx = student['current_step']

        if current_idx < len(task_ids):
            actual_task_id = task_ids[current_idx]
            task_row = conn.execute("SELECT task_text FROM tasks WHERE id = ?", (actual_task_id,)).fetchone()
            task_text = task_row['task_text'] if task_row else "Nieznane zadanie"

            conn.execute("""
                INSERT INTO submitted_solutions_history (student_name, ip, task_id, task_text, accepted_code, submitted_at)
                VALUES (?, ?, ?, ?, ?, ?)
            """, (
                student['student_name'],
                student_ip,
                actual_task_id if task_row else None,
                task_text,
                student['submitted_code'],
                datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            ))

            conn.execute("""
                UPDATE student_state
                SET current_step = current_step + 1, task_uuid = ?, progress = 0,
                    help_requested = 0, submitted_code = '', rejection_message = ''
                WHERE ip = ?
            """, (str(uuid.uuid4()), student_ip))

            return jsonify({"success": True})

        return jsonify({"success": False, "message": "Uczeń zakończył już cały dostępny zestaw zadań."})


@app.route('/reject_task', methods=['POST'])
def reject_task():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    student_ip = request.form.get('ip', '').strip()
    reason = request.form.get('reason', '').strip()
    has_code = 'code' in request.form
    edited_code = request.form.get('code', '')

    msg = reason if reason else "Twój kod wymaga poprawek."

    with get_db() as conn:
        if has_code:
            conn.execute("""
                UPDATE student_state
                SET progress = 0, help_requested = 0, rejection_message = ?, submitted_code = ?
                WHERE ip = ?
            """, (msg, edited_code, student_ip))
        else:
            conn.execute("""
                UPDATE student_state
                SET progress = 0, help_requested = 0, rejection_message = ?
                WHERE ip = ?
            """, (msg, student_ip))

    return jsonify({"success": True})


@app.route('/restart_tasks', methods=['POST'])
def restart_tasks():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    with get_db() as conn:
        set_config(conn, 'lesson_started', '0')
        set_config(conn, 'submissions_allowed', '1')
        set_config(conn, 'active_task_map', '')
        set_config(conn, 'active_task_set_label', '')
        set_config(conn, 'current_total_tasks', '0')
        set_config(conn, 'shuffle_mode', '0')

        rows = conn.execute("SELECT ip FROM student_state").fetchall()
        for row in rows:
            conn.execute("""
                UPDATE student_state
                SET current_step = 0, task_uuid = ?, progress = 0, help_requested = 0,
                    submitted_code = '', rejection_message = '', task_map = '',
                    task_set_label = ''
                WHERE ip = ?
            """, (str(uuid.uuid4()), row['ip']))

    return jsonify({"success": True})


# ==========================================
# SEKCJA ADMINISTRACYJNA - ZARZĄDZANIE UCZNIAMI
# ==========================================

@app.route('/admin/users')
def admin_users():
    check_ip_permission()
    if not is_teacher_logged_in():
        return redirect(url_for('login'))

    error_msg = request.args.get('error', '')
    with get_db() as conn:
        all_users = conn.execute("SELECT id, full_name, alias FROM allowed_users ORDER BY full_name ASC").fetchall()

    return render_template('admin_users.html', users=all_users, error=error_msg)


@app.route('/admin/add_user', methods=['POST'])
def admin_add_user():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    user_id = request.form.get('user_id', '').strip()
    full_name = request.form.get('full_name', '').strip()
    alias = request.form.get('alias', '').strip() or None

    if not full_name:
        return redirect(url_for('admin_users', error="Imię i nazwisko nie może być puste."))

    try:
        with get_db() as conn:
            if user_id:
                conn.execute("""
                    UPDATE allowed_users
                    SET full_name = ?, alias = ?
                    WHERE id = ?
                """, (full_name, alias, int(user_id)))
            else:
                conn.execute("""
                    INSERT INTO allowed_users (full_name, alias)
                    VALUES (?, ?)
                """, (full_name, alias))
    except sqlite3.IntegrityError:
        return redirect(url_for('admin_users', error=f"Alias '{alias}' jest już przypisany do innego ucznia."))

    return redirect(url_for('admin_users'))


@app.route('/admin/delete_user/<int:user_id>', methods=['POST'])
def admin_delete_user(user_id):
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    with get_db() as conn:
        conn.execute("DELETE FROM allowed_users WHERE id = ?", (user_id,))

    return redirect(url_for('admin_users'))


# ==========================================
# SEKCJA ADMINISTRACYJNA - BANK ZADAŃ I TAGÓW
# ==========================================

@app.route('/admin/tasks')
def admin_tasks():
    check_ip_permission()
    if not is_teacher_logged_in():
        return redirect(url_for('login'))

    with get_db() as conn:
        query = """
            SELECT t.id, t.task_text, GROUP_CONCAT(tg.tag_name) as tag_list
            FROM tasks t
            LEFT JOIN task_tags tt ON t.id = tt.task_id
            LEFT JOIN tags tg ON tt.tag_id = tg.id
            GROUP BY t.id
            ORDER BY t.id DESC
        """
        all_tasks = conn.execute(query).fetchall()

    return render_template('admin_tasks.html', tasks=all_tasks)


@app.route('/admin/add_task', methods=['POST'])
def admin_add_task():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    task_text = request.form.get('task_text', '').strip()
    raw_tags = request.form.get('tags', '').strip()

    if not task_text:
        return redirect(url_for('admin_tasks'))

    with get_db() as conn:
        cursor = conn.execute("INSERT INTO tasks (task_text) VALUES (?)", (task_text,))
        new_task_id = cursor.lastrowid

        if raw_tags:
            tag_names = list(set([t.strip().lower() for t in raw_tags.split(',') if t.strip()]))
            for name in tag_names:
                conn.execute("INSERT OR IGNORE INTO tags (tag_name) VALUES (?)", (name,))
                tag_row = conn.execute("SELECT id FROM tags WHERE tag_name = ?", (name,)).fetchone()
                if tag_row:
                    conn.execute(
                        "INSERT OR IGNORE INTO task_tags (task_id, tag_id) VALUES (?, ?)",
                        (new_task_id, tag_row['id'])
                    )

    return redirect(url_for('admin_tasks'))


@app.route('/admin/delete_task/<int:task_id>', methods=['POST'])
def admin_delete_task(task_id):
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    with get_db() as conn:
        conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
        conn.execute("DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM task_tags)")

    return redirect(url_for('admin_tasks'))


# ==========================================
# SEKCJA ADMINISTRACYJNA - ARCHIWUM ROZWIĄZAŃ
# ==========================================

@app.route('/admin/history')
def admin_history():
    check_ip_permission()
    if not is_teacher_logged_in():
        return redirect(url_for('login'))

    with get_db() as conn:
        query = """
            SELECT DISTINCT student_name
            FROM submitted_solutions_history
            ORDER BY student_name ASC
        """
        all_students = conn.execute(query).fetchall()

    return render_template('admin_history.html', students=all_students)


@app.route('/admin/get_history')
def admin_get_history():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    student_name = request.args.get('name', '').strip()
    if not student_name:
        return jsonify([])

    with get_db() as conn:
        query = """
            SELECT task_id, task_text, accepted_code, ip, submitted_at
            FROM submitted_solutions_history
            WHERE student_name = ?
            ORDER BY id DESC
        """
        cursor = conn.execute(query, (student_name,))

        history_list = [
            {
                "task_id": row["task_id"],
                "task_text": row["task_text"],
                "accepted_code": row["accepted_code"],
                "ip": row["ip"],
                "submitted_at": row["submitted_at"]
            }
            for row in cursor.fetchall()
        ]

    return jsonify(history_list)


# ==========================================
# SEKCJA ADMINISTRACYJNA - HISTORIA LEKCJI
# ==========================================

@app.route('/admin/lessons')
def admin_lessons():
    check_ip_permission()
    if not is_teacher_logged_in():
        return redirect(url_for('login'))

    with get_db() as conn:
        lesson_started = get_config(conn, 'lesson_started', '0') == '1'
        submissions_allowed = get_config(conn, 'submissions_allowed', '1') == '1'
        if lesson_started and submissions_allowed:
            abort(403)

        all_lessons = conn.execute("SELECT * FROM lesson_history ORDER BY id DESC").fetchall()

    return render_template('admin_lessons.html', lessons=all_lessons)


@app.route('/admin/save_lesson', methods=['POST'])
def admin_save_lesson():
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    lesson_name = request.form.get('lesson_name', '').strip()
    if not lesson_name:
        return redirect(url_for('admin_lessons'))

    with get_db() as conn:
        cursor = conn.execute("INSERT INTO lesson_history (name) VALUES (?)", (lesson_name,))
        lesson_id = cursor.lastrowid

        students_state = conn.execute("SELECT * FROM student_state").fetchall()
        for s in students_state:
            conn.execute("""
                INSERT INTO lesson_history_states
                (lesson_id, ip, student_name, current_step, task_uuid, progress, help_requested, submitted_code, rejection_message, task_map, task_set_label)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                lesson_id, s['ip'], s['student_name'], s['current_step'], s['task_uuid'],
                s['progress'], s['help_requested'], s['submitted_code'], s['rejection_message'],
                s['task_map'], s['task_set_label'] or ''
            ))

    return redirect(url_for('admin_lessons'))


@app.route('/admin/load_lesson/<int:lesson_id>', methods=['POST'])
def admin_load_lesson(lesson_id):
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    with get_db() as conn:
        lesson_started = get_config(conn, 'lesson_started', '0') == '1'
        submissions_allowed = get_config(conn, 'submissions_allowed', '1') == '1'
        if lesson_started and submissions_allowed:
            abort(403)

        saved_states = conn.execute("SELECT * FROM lesson_history_states WHERE lesson_id = ?", (lesson_id,)).fetchall()
        if not saved_states:
            return redirect(url_for('admin_lessons'))

        conn.execute("DELETE FROM student_state")

        restored_map = ''
        restored_label = ''
        for s in saved_states:
            saved_label = s['task_set_label'] or ''
            conn.execute("""
                INSERT INTO student_state
                (ip, student_name, current_step, task_uuid, progress, help_requested, submitted_code, rejection_message, task_map, task_set_label)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                s['ip'], s['student_name'], s['current_step'], s['task_uuid'],
                s['progress'], s['help_requested'], s['submitted_code'], s['rejection_message'],
                s['task_map'], saved_label
            ))
            if not restored_map and s['task_map']:
                restored_map = s['task_map']
                restored_label = saved_label

        restored_task_ids = parse_task_map(restored_map)
        set_config(conn, 'active_task_map', restored_map)
        set_config(conn, 'active_task_set_label', restored_label)
        set_config(conn, 'current_total_tasks', str(len(restored_task_ids)))
        set_config(conn, 'shuffle_mode', '0')
        set_config(conn, 'lesson_started', '1' if restored_task_ids else '0')
        set_config(conn, 'submissions_allowed', '0' if restored_task_ids else '1')

    return redirect(url_for('teacher_view'))


@app.route('/admin/delete_lesson/<int:lesson_id>', methods=['POST'])
def admin_delete_lesson(lesson_id):
    check_ip_permission()
    if not is_teacher_logged_in():
        abort(401)

    with get_db() as conn:
        conn.execute("DELETE FROM lesson_history WHERE id = ?", (lesson_id,))

    return redirect(url_for('admin_lessons'))


init_db()

if __name__ == '__main__':
    app.run(host='0.0.0.0', port=5000, debug=False)
