let selectedStudentIp = null;
let globalStateCache = null;
let pyodideInstance = null;
let isPreviewDirty = false;
let lastServerCodeForSelected = '';

let isMonitorIOReady = false;

const MONITOR_IO_SETUP_PY = `
import sys, io, builtins, types

def _install_monitor_io(prompt_fn):
    mod = types.ModuleType('_monitor_io')

    def _derive_dialog_message(prompt_str):
        if prompt_str:
            return prompt_str
        out = sys.stdout
        if hasattr(out, 'getvalue'):
            lines = [ln.strip() for ln in out.getvalue().splitlines() if ln.strip()]
            if lines:
                return lines[-1]
        return "Podaj dane wejściowe (input):"

    def _read_line(prompt_str="", echo=True):
        msg = _derive_dialog_message(prompt_str)
        val = prompt_fn(msg)
        if val is None:
            return None
        text = str(val)
        if echo and hasattr(sys.stdout, 'write'):
            sys.stdout.write(prompt_str + text + "\\n")
        return text

    def _monitor_input(prompt=""):
        prompt_str = "" if prompt is None else str(prompt)
        text = _read_line(prompt_str, echo=True)
        if text is None:
            raise EOFError("Anulowano wprowadzanie danych (input).")
        return text.rstrip("\\r\\n")

    class _MonitorStdin(io.TextIOBase):
        def __init__(self):
            self._buf = ""

        def readable(self):
            return True

        def isatty(self):
            return False

        def readline(self, size=-1):
            if not self._buf:
                text = _read_line("", echo=True)
                if text is None:
                    return ""
                self._buf = text if text.endswith("\\n") else text + "\\n"
            if size is None or size < 0 or size >= len(self._buf):
                res = self._buf
                self._buf = ""
                return res
            res = self._buf[:size]
            self._buf = self._buf[size:]
            return res

        def read(self, size=-1):
            if size is not None and size >= 0:
                chunks = []
                remaining = size
                while remaining > 0:
                    part = self.readline(remaining)
                    if not part:
                        break
                    chunks.append(part)
                    remaining -= len(part)
                return "".join(chunks)
            parts = []
            while True:
                line = self.readline()
                if not line:
                    break
                parts.append(line)
            return "".join(parts)

    def reset():
        sys.stdout = io.StringIO()
        sys.stdin = _MonitorStdin()
        builtins.input = _monitor_input

    mod.reset = reset
    sys.modules['_monitor_io'] = mod
    reset()

_install_monitor_io(_monitor_prompt_fn)
del _install_monitor_io, _monitor_prompt_fn
`;

function ensureMonitorIO(instance) {
    if (!isMonitorIOReady) {
        instance.globals.set('_monitor_prompt_fn', (msg) => {
            const res = window.prompt(msg);
            return res === null ? null : String(res);
        });
        instance.runPython(MONITOR_IO_SETUP_PY);
        isMonitorIOReady = true;
    } else {
        instance.runPython("import sys; sys.modules['_monitor_io'].reset()");
    }
}

async function initTeacherPyodide() {
    const terminal = document.getElementById('teacherTerminal');
    try {
        pyodideInstance = await loadPyodide();
        ensureMonitorIO(pyodideInstance);
        if (terminal) terminal.innerText = "Wirtualny interpreter Python gotowy do ewaluacji rozwiązań.";
    } catch (err) {
        if (terminal) terminal.innerText = "Błąd inicjalizacji interpretera Pyodide: " + err;
    }
}

async function runStudentCode() {
    if (!pyodideInstance) {
        alert("Trwa uruchamianie interpretera Pythona. Poczekaj chwilę...");
        return;
    }
    const code = document.getElementById('globalCodePreview').value;
    const terminal = document.getElementById('teacherTerminal');

    if (terminal) {
        terminal.innerText = "Uruchamianie kodu ucznia...\n";
        terminal.style.color = "#ffffff";
    }
    try {
        ensureMonitorIO(pyodideInstance);
        await pyodideInstance.runPythonAsync(code);
        const stdout = pyodideInstance.runPython("sys.stdout.getvalue() if hasattr(sys.stdout, 'getvalue') else ''");
        if (terminal) {
            terminal.innerText = stdout ? stdout : "Program zakończył działanie (brak danych wyjściowych).";
            terminal.style.color = "#00ff00";
        }
    } catch (err) {
        if (terminal) {
            terminal.innerText = err.message;
            terminal.style.color = "#ff6b6b";
        }
    }
}

function ipToBoxId(ip) {
    return 'box-' + ip.replace(/\./g, '-');
}

function createStudentBarElement(ip, name) {
    const bar = document.createElement('div');
    bar.id = ipToBoxId(ip);
    bar.className = 'student-bar pending';
    bar.dataset.ip = ip;
    bar.addEventListener('click', () => selectStudent(ip));

    const infoBlock = document.createElement('div');
    infoBlock.className = 'student-info-block';
    const nameEl = document.createElement('strong');
    nameEl.className = 'student-name-text';
    nameEl.textContent = name;
    const ipEl = document.createElement('small');
    ipEl.className = 'student-ip-text';
    ipEl.textContent = ip;
    infoBlock.appendChild(nameEl);
    infoBlock.appendChild(ipEl);

    const taskBlock = document.createElement('div');
    taskBlock.className = 'student-task-block';
    taskBlock.textContent = 'Zad: -';

    const statusBlock = document.createElement('div');
    statusBlock.className = 'student-status-block';
    const statusText = document.createElement('span');
    statusText.className = 'status-text';
    statusText.textContent = '...';
    statusBlock.appendChild(statusText);

    bar.appendChild(infoBlock);
    bar.appendChild(taskBlock);
    bar.appendChild(statusBlock);
    return bar;
}

function setAssignFeedback(msg, isError) {
    const box = document.getElementById('assignFeedback');
    if (!box) return;
    if (!msg) {
        box.style.display = 'none';
        box.textContent = '';
        box.className = 'assign-feedback';
        return;
    }
    box.textContent = msg;
    box.className = 'assign-feedback ' + (isError ? 'err' : 'ok');
    box.style.display = 'block';
}

function syncTagSelectOptions(selectId, tags) {
    if (!Array.isArray(tags)) return;
    const select = document.getElementById(selectId);
    if (!select) return;
    const existing = Array.from(select.options).slice(1).map(opt => opt.value);
    const isSame = existing.length === tags.length && existing.every((val, idx) => val === tags[idx]);
    if (isSame) return;

    const prevValue = select.value;
    while (select.options.length > 1) {
        select.remove(1);
    }
    tags.forEach(tagName => {
        const opt = document.createElement('option');
        opt.value = tagName;
        opt.textContent = tagName;
        select.appendChild(opt);
    });
    select.value = tags.includes(prevValue) ? prevValue : "";
}

function selectStudent(ip) {
    selectedStudentIp = ip;
    isPreviewDirty = false;
    setAssignFeedback('', false);
    updateRightPanel(true);

    document.querySelectorAll('.student-bar').forEach(el => el.classList.remove('selected-bar'));
    const currentBox = document.getElementById(ipToBoxId(ip));
    if (currentBox) currentBox.classList.add('selected-bar');
}

function resetRightPanel() {
    selectedStudentIp = null;
    isPreviewDirty = false;
    lastServerCodeForSelected = '';
    setAssignFeedback('', false);
    const placeholder = document.getElementById('codeViewerPlaceholder');
    const content = document.getElementById('codeViewerContent');
    const previewBox = document.getElementById('globalCodePreview');
    if (placeholder) placeholder.style.display = 'flex';
    if (content) content.style.display = 'none';
    if (previewBox) previewBox.value = '';
}

function updateRightPanel(forceCodeReload) {
    if (!selectedStudentIp || !globalStateCache) return;

    if (!(selectedStudentIp in globalStateCache.names)) {
        resetRightPanel();
        return;
    }

    const placeholder = document.getElementById('codeViewerPlaceholder');
    const content = document.getElementById('codeViewerContent');
    const nameHeader = document.getElementById('viewedStudentName');
    const ipSub = document.getElementById('viewedStudentIp');
    const previewBox = document.getElementById('globalCodePreview');
    const acceptBtn = document.getElementById('acceptBtn');
    const rejectBtn = document.getElementById('rejectBtn');

    if (placeholder) placeholder.style.display = 'none';
    if (content) content.style.display = 'flex';

    const studentTaskTotal = globalStateCache.task_totals
        ? (globalStateCache.task_totals[selectedStudentIp] || 0)
        : (globalStateCache.total_tasks || 0);
    const studentTaskSet = (globalStateCache.task_sets && globalStateCache.task_sets[selectedStudentIp]) || "";
    const isFinished = globalStateCache.finished
        ? Boolean(globalStateCache.finished[selectedStudentIp])
        : false;
    const shownStep = isFinished ? studentTaskTotal : ((globalStateCache.task_numbers && globalStateCache.task_numbers[selectedStudentIp]) || 0);

    const name = globalStateCache.names[selectedStudentIp] || "Nieznany uczeń";
    if (nameHeader) nameHeader.innerText = "Stanowisko: " + name;
    if (ipSub) {
        let meta = "IP ucznia: " + selectedStudentIp;
        if (globalStateCache.lesson_started && studentTaskTotal > 0) {
            if (studentTaskSet) meta += " | Zestaw: " + studentTaskSet;
            meta += isFinished
                ? " | Ukończono (" + studentTaskTotal + " / " + studentTaskTotal + ")"
                : " | Zadanie: " + shownStep + " / " + studentTaskTotal;
        } else if (!globalStateCache.lesson_started) {
            meta += " | Lekcja nieuruchomiona (użyj START, aby przydzielać zestawy)";
        } else {
            meta += " | Brak przydzielonego zestawu";
        }
        ipSub.innerText = meta;
    }

    const actionsDisabled = !globalStateCache.lesson_started || studentTaskTotal === 0 || isFinished;
    if (acceptBtn) acceptBtn.disabled = actionsDisabled;
    if (rejectBtn) rejectBtn.disabled = actionsDisabled;

    const assignDisabled = !globalStateCache.lesson_started;
    const studentTagSelect = document.getElementById('studentTagSelect');
    const studentShuffleCheck = document.getElementById('studentShuffleCheck');
    const assignAppendBtn = document.getElementById('assignAppendBtn');
    const assignReplaceBtn = document.getElementById('assignReplaceBtn');
    if (studentTagSelect) studentTagSelect.disabled = assignDisabled;
    if (studentShuffleCheck) studentShuffleCheck.disabled = assignDisabled;
    if (assignAppendBtn) assignAppendBtn.disabled = assignDisabled;
    if (assignReplaceBtn) assignReplaceBtn.disabled = assignDisabled;

    const serverCode = globalStateCache.codes[selectedStudentIp] || "";
    const codeChangedOnServer = serverCode !== lastServerCodeForSelected;

    if (forceCodeReload || (codeChangedOnServer && !isPreviewDirty)) {
        if (previewBox) previewBox.value = serverCode;
        lastServerCodeForSelected = serverCode;
        isPreviewDirty = false;
        const terminal = document.getElementById('teacherTerminal');
        if (terminal && forceCodeReload) {
            terminal.innerText = serverCode
                ? "Wczytano kod stanowiska. Kliknij 'URUCHOM KOD UCZNIA' celem weryfikacji."
                : "Brak przesłanego kodu dla tego zadania.";
            terminal.style.color = "#ffffff";
        }
    }
}

function refreshStatus() {
    fetch('/status')
    .then(res => {
        if (res.status === 401) {
            window.location.href = '/login';
            return null;
        }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    })
    .then(data => {
        if (!data) return;
        globalStateCache = data;

        if (Array.isArray(data.tags)) {
            syncTagSelectOptions('lessonTagSelect', data.tags);
            syncTagSelectOptions('studentTagSelect', data.tags);
        }

        const startBtn = document.getElementById('startLessonBtn');
        const stopBtn = document.getElementById('stopLessonBtn');
        const shuffleWrap = document.getElementById('shuffleOptionWrapper');
        const tagWrap = document.getElementById('tagSelectWrapper');
        const lessonsLink = document.getElementById('historyLessonsLink');
        const statusGrid = document.getElementById('statusGrid');
        const dashboardContainer = document.getElementById('dashboardContainer');

        if (dashboardContainer) {
            dashboardContainer.setAttribute('data-total-tasks', data.total_tasks || 0);
        }

        if (data.lesson_started) {
            if (shuffleWrap) shuffleWrap.style.display = 'none';
            if (tagWrap) tagWrap.style.display = 'none';

            if (data.submissions_allowed) {
                if (startBtn) startBtn.style.display = 'none';
                if (stopBtn) stopBtn.style.display = 'inline-flex';
                if (lessonsLink) lessonsLink.style.display = 'none';
            } else {
                if (startBtn) {
                    startBtn.style.display = 'inline-flex';
                    startBtn.innerText = "WZNÓW";
                }
                if (stopBtn) stopBtn.style.display = 'none';
                if (lessonsLink) lessonsLink.style.display = 'inline-flex';
            }
        } else {
            if (startBtn) {
                startBtn.style.display = 'inline-flex';
                startBtn.innerText = "START";
            }
            if (stopBtn) stopBtn.style.display = 'none';
            if (shuffleWrap) shuffleWrap.style.display = 'flex';
            if (tagWrap) tagWrap.style.display = 'block';
            if (lessonsLink) lessonsLink.style.display = 'inline-flex';
        }

        if (statusGrid) {
            const orderedIps = data.ordered_ips || Object.keys(data.progress);
            const activeSet = new Set(orderedIps);

            Array.from(statusGrid.querySelectorAll('.student-bar')).forEach(el => {
                const ip = el.dataset.ip;
                if (!activeSet.has(ip)) el.remove();
            });

            orderedIps.forEach((ip, idx) => {
                const id = ipToBoxId(ip);
                let el = document.getElementById(id);
                if (!el) {
                    el = createStudentBarElement(ip, data.names[ip] || ip);
                }

                if (statusGrid.children[idx] !== el) {
                    statusGrid.insertBefore(el, statusGrid.children[idx] || null);
                }

                const statusTxt = el.querySelector('.status-text');
                const taskBlock = el.querySelector('.student-task-block');
                const nameEl = el.querySelector('.student-name-text');
                const ipEl = el.querySelector('.student-ip-text');

                if (nameEl && data.names[ip]) nameEl.textContent = data.names[ip];
                const stSet = (data.task_sets && data.task_sets[ip]) ? data.task_sets[ip] : '';
                if (ipEl) {
                    ipEl.textContent = (data.lesson_started && stSet) ? (ip + " · " + stSet) : ip;
                }
                el.title = (data.lesson_started && stSet) ? (ip + " — zestaw: " + stSet) : ip;

                const stTotal = (data.task_totals && data.task_totals[ip] !== undefined)
                    ? data.task_totals[ip]
                    : (data.total_tasks || 0);
                const isFinished = data.finished ? Boolean(data.finished[ip]) : false;

                if (taskBlock) {
                    if (data.lesson_started && stTotal > 0) {
                        const shownStep = isFinished ? stTotal : data.task_numbers[ip];
                        taskBlock.textContent = "Zad: " + shownStep + " / " + stTotal;
                    } else {
                        taskBlock.textContent = "Zad: -";
                    }
                }

                let baseClass = 'student-bar ';
                if (ip === selectedStudentIp) baseClass += 'selected-bar ';

                if (data.help[ip]) {
                    el.className = baseClass + 'need-help';
                    if (statusTxt) statusTxt.textContent = "POMOC";
                } else if (data.progress[ip]) {
                    el.className = baseClass + 'done';
                    if (statusTxt) statusTxt.textContent = "OCENA";
                } else if (isFinished) {
                    el.className = baseClass + 'finished';
                    if (statusTxt) statusTxt.textContent = "KONIEC";
                } else {
                    el.className = baseClass + 'pending';
                    if (statusTxt) statusTxt.textContent = (data.lesson_started && stTotal > 0) ? "Praca" : "Blokada";
                }
            });
        }

        updateRightPanel(false);
    })
    .catch(err => console.error("Błąd odświeżania dashboardu:", err));
}


function assignTasksToSelected(mode) {
    if (!selectedStudentIp || !globalStateCache) return;
    if (!globalStateCache.lesson_started) {
        setAssignFeedback("Najpierw uruchom lekcję (START).", true);
        return;
    }

    const tagSelect = document.getElementById('studentTagSelect');
    const shuffleCheck = document.getElementById('studentShuffleCheck');
    const selectedTag = tagSelect ? tagSelect.value : "";
    const shouldShuffle = shuffleCheck ? shuffleCheck.checked : false;
    const studentName = globalStateCache.names[selectedStudentIp] || selectedStudentIp;
    const isFinished = globalStateCache.finished ? Boolean(globalStateCache.finished[selectedStudentIp]) : false;
    const isWaitingReview = globalStateCache.progress ? Boolean(globalStateCache.progress[selectedStudentIp]) : false;
    const stTotal = globalStateCache.task_totals ? (globalStateCache.task_totals[selectedStudentIp] || 0) : 0;
    const labelText = selectedTag || "wszystkie zadania";

    if (mode === 'replace' && stTotal > 0 && !isFinished) {
        const promptMsg = isWaitingReview
            ? "Uczeń (" + studentName + ") ma wysłane rozwiązanie czekające na ocenę. Zastąpić cały jego zestaw zakresem: " + labelText + "?"
            : "Zastąpić bieżący zestaw ucznia (" + studentName + ") zakresem: " + labelText + "? Postęp w aktualnym bloku wróci do zadania 1.";
        if (!confirm(promptMsg)) return;
    }

    const targetIp = selectedStudentIp;
    const appendBtn = document.getElementById('assignAppendBtn');
    const replaceBtn = document.getElementById('assignReplaceBtn');
    if (appendBtn) appendBtn.disabled = true;
    if (replaceBtn) replaceBtn.disabled = true;

    fetch('/assign_student_tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            ip: targetIp,
            tag: selectedTag,
            shuffle: shouldShuffle,
            mode: mode
        })
    })
    .then(res => res.json().then(data => ({ ok: res.ok, status: res.status, data })))
    .then(({ ok, status, data }) => {
        if (status === 401) {
            window.location.href = '/login';
            return;
        }
        if (ok && data.success) {
            if (selectedStudentIp === targetIp) {
                if (data.reset_view) {
                    const previewBox = document.getElementById('globalCodePreview');
                    if (previewBox) previewBox.value = "";
                    isPreviewDirty = false;
                    lastServerCodeForSelected = "";
                    const terminal = document.getElementById('teacherTerminal');
                    if (terminal) {
                        terminal.innerText = "Przydzielono nowy zestaw zadań. Oczekiwanie na rozwiązanie ucznia.";
                        terminal.style.color = "#ffffff";
                    }
                }
                if (data.mode === 'replace') {
                    setAssignFeedback("Zastąpiono zestaw: " + data.task_set_label + " (" + data.total_tasks + " zad.).", false);
                } else {
                    const dupNote = data.skipped_duplicates > 0 ? ", pominięto duplikaty: " + data.skipped_duplicates : "";
                    setAssignFeedback("Dopisano " + data.added_count + " zad. (" + data.task_set_label + ", razem: " + data.total_tasks + dupNote + ").", false);
                }
            }
            refreshStatus();
        } else {
            if (selectedStudentIp === targetIp) {
                setAssignFeedback(data.message || "Nie udało się przydzielić zestawu.", true);
            }
            refreshStatus();
        }
    })
    .catch(err => {
        if (selectedStudentIp === targetIp) {
            setAssignFeedback("Błąd połączenia z serwerem: " + err, true);
        }
        refreshStatus();
    });
}

function triggerStartLesson() {
    const tagSelect = document.getElementById('lessonTagSelect');
    const shuffleCheck = document.getElementById('shuffleCheck');

    const payload = {
        tag: tagSelect ? tagSelect.value : "",
        shuffle: shuffleCheck ? shuffleCheck.checked : false
    };

    fetch('/start_lesson', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    })
    .then(res => res.json().then(data => ({ ok: res.ok, status: res.status, data })))
    .then(({ ok, status, data }) => {
        if (status === 401) {
            window.location.href = '/login';
            return;
        }
        if (ok && data.success) {
            isPreviewDirty = false;
            lastServerCodeForSelected = '';
            refreshStatus();
        } else {
            alert("Błąd: " + (data.message || "Nie udało się uruchomić lekcji."));
        }
    })
    .catch(err => alert("Błąd połączenia z serwerem: " + err));
}

function triggerStopLesson() {
    fetch('/stop_lesson', { method: 'POST' })
    .then(res => {
        if (res.status === 401) { window.location.href = '/login'; return; }
        refreshStatus();
    });
}

function restartAll() {
    if (!confirm("Czy na pewno chcesz wyczyścić stan bieżącej lekcji i zresetować postępy uczniów?")) return;

    fetch('/restart_tasks', { method: 'POST' })
    .then(res => {
        if (res.status === 401) { window.location.href = '/login'; return null; }
        return res.json();
    })
    .then(data => {
        if (!data) return;
        if (data.success) {
            resetRightPanel();
            refreshStatus();
        } else {
            alert("Błąd: " + (data.message || "Nie udało się zresetować lekcji."));
        }
    })
    .catch(err => alert("Błąd połączenia z serwerem: " + err));
}

function acceptSelected() {
    if (!selectedStudentIp) return;
    const params = new URLSearchParams();
    params.append('ip', selectedStudentIp);

    fetch('/accept_task', { method: 'POST', body: params })
    .then(res => res.json().then(data => ({ ok: res.ok, status: res.status, data })))
    .then(({ ok, status, data }) => {
        if (status === 401) { window.location.href = '/login'; return; }
        if (ok && data.success) {
            const previewBox = document.getElementById('globalCodePreview');
            if (previewBox) previewBox.value = "";
            isPreviewDirty = false;
            lastServerCodeForSelected = "";
            refreshStatus();
        } else {
            alert(data.message || "Nie udało się zaliczyć zadania.");
        }
    })
    .catch(err => alert("Błąd połączenia z serwerem: " + err));
}

function rejectSelected() {
    if (!selectedStudentIp) return;
    const reason = prompt("Wpisz uwagi i wskazówki dla ucznia (co należy poprawić):");
    if (reason === null) return;

    const params = new URLSearchParams();
    params.append('ip', selectedStudentIp);
    params.append('reason', reason);

    const previewBox = document.getElementById('globalCodePreview');
    if (previewBox && isPreviewDirty) {
        params.append('code', previewBox.value);
    }

    fetch('/reject_task', { method: 'POST', body: params })
    .then(res => res.json().then(data => ({ ok: res.ok, status: res.status, data })))
    .then(({ ok, status, data }) => {
        if (status === 401) { window.location.href = '/login'; return; }
        if (ok && data.success) {
            isPreviewDirty = false;
            if (previewBox) lastServerCodeForSelected = previewBox.value;
            refreshStatus();
        } else {
            alert(data.message || "Nie udało się zwrócić zadania.");
        }
    })
    .catch(err => alert("Błąd połączenia z serwerem: " + err));
}

const CODE_INDENT = '    '; // 4 spacje (PEP 8); aby wstawiać literalny znak tabulacji, zmień na '\t'

function replaceTextPreservingUndo(textarea, start, end, replacement) {
    const before = textarea.value;
    textarea.focus();
    textarea.setSelectionRange(start, end);
    let applied = false;
    try {
        if (replacement.length > 0) {
            applied = document.execCommand('insertText', false, replacement);
        } else if (start !== end) {
            applied = document.execCommand('delete', false);
        } else {
            applied = true;
        }
    } catch (err) {
        applied = false;
    }
    const expected = before.slice(0, start) + replacement + before.slice(end);
    if (!applied || textarea.value !== expected) {
        if (textarea.value !== before) {
            textarea.value = before;
        }
        textarea.setRangeText(replacement, start, end, 'end');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
}

function attachTabIndentation(textarea, indent = CODE_INDENT) {
    if (!textarea) return;
    textarea.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.isComposing || e.keyCode === 229) return;
        if (textarea.disabled || textarea.readOnly) return;

        e.preventDefault();

        const value = textarea.value;
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;

        if (!e.shiftKey) {
            const hasMultiLineSelection = start !== end && value.slice(start, end).includes('\n');
            if (!hasMultiLineSelection) {
                replaceTextPreservingUndo(textarea, start, end, indent);
                textarea.setSelectionRange(start + indent.length, start + indent.length);
                return;
            }

            const lineStart = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
            const effectiveEnd = (end > start && value[end - 1] === '\n') ? end - 1 : end;
            const nextNewline = value.indexOf('\n', effectiveEnd);
            const lineEnd = nextNewline === -1 ? value.length : nextNewline;

            const block = value.slice(lineStart, lineEnd);
            const lines = block.split('\n');
            const updated = lines.map(line => indent + line).join('\n');
            const totalAdded = lines.length * indent.length;

            replaceTextPreservingUndo(textarea, lineStart, lineEnd, updated);
            const newStart = (start === lineStart) ? lineStart : start + indent.length;
            textarea.setSelectionRange(newStart, end + totalAdded);
            return;
        }

        // Shift+Tab: zmniejszenie wcięcia bieżącej linii lub zaznaczonych linii
        const lineStart = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
        const effectiveEnd = (end > start && value[end - 1] === '\n') ? end - 1 : end;
        const nextNewline = value.indexOf('\n', effectiveEnd);
        const lineEnd = nextNewline === -1 ? value.length : nextNewline;

        const block = value.slice(lineStart, lineEnd);
        const lines = block.split('\n');

        let pos = lineStart;
        let removedSoFar = 0;
        let newStart = start;
        let newEnd = end;
        const step = indent === '\t' ? 4 : indent.length;

        const updatedLines = lines.map((line) => {
            let remove = 0;
            if (line.startsWith(indent)) {
                remove = indent.length;
            } else if (line.startsWith('\t')) {
                remove = 1;
            } else {
                const leadingSpaces = line.match(/^ +/);
                if (leadingSpaces) {
                    remove = Math.min(leadingSpaces[0].length, step);
                }
            }

            const lineEndPos = pos + line.length;
            if (start >= pos && start <= lineEndPos) {
                newStart = Math.max(pos - removedSoFar, start - removedSoFar - remove);
            }
            if (end >= pos && end <= lineEndPos) {
                newEnd = Math.max(pos - removedSoFar, end - removedSoFar - remove);
            }

            pos = lineEndPos + 1;
            removedSoFar += remove;
            return line.slice(remove);
        });

        if (removedSoFar === 0) return;

        if (end > lineEnd) {
            newEnd = end - removedSoFar;
        }
        newEnd = Math.max(newStart, newEnd);

        replaceTextPreservingUndo(textarea, lineStart, lineEnd, updatedLines.join('\n'));
        textarea.setSelectionRange(newStart, newEnd);
    });
}

document.addEventListener('DOMContentLoaded', () => {
    const previewBox = document.getElementById('globalCodePreview');
    if (previewBox) {
        previewBox.addEventListener('input', () => {
            isPreviewDirty = (previewBox.value !== lastServerCodeForSelected);
        });
        attachTabIndentation(previewBox);
    }
    initTeacherPyodide();
    refreshStatus();
    setInterval(refreshStatus, 1000);
});
