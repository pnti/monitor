let selectedStudentIp = null;
let globalStateCache = null;
let pyodideInstance = null;
let isPreviewDirty = false;
let lastServerCodeForSelected = '';

async function initTeacherPyodide() {
    const terminal = document.getElementById('teacherTerminal');
    try {
        pyodideInstance = await loadPyodide();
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
        pyodideInstance.runPython(`import sys, io; sys.stdout = io.StringIO()`);
        await pyodideInstance.runPythonAsync(code);
        const stdout = pyodideInstance.runPython("sys.stdout.getvalue()");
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

function selectStudent(ip) {
    selectedStudentIp = ip;
    isPreviewDirty = false;
    updateRightPanel(true);

    document.querySelectorAll('.student-bar').forEach(el => el.classList.remove('selected-bar'));
    const currentBox = document.getElementById(ipToBoxId(ip));
    if (currentBox) currentBox.classList.add('selected-bar');
}

function resetRightPanel() {
    selectedStudentIp = null;
    isPreviewDirty = false;
    lastServerCodeForSelected = '';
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

    const name = globalStateCache.names[selectedStudentIp] || "Nieznany uczeń";
    if (nameHeader) nameHeader.innerText = "Stanowisko: " + name;
    if (ipSub) ipSub.innerText = "IP ucznia: " + selectedStudentIp;

    const studentTaskTotal = globalStateCache.task_totals
        ? (globalStateCache.task_totals[selectedStudentIp] || 0)
        : (globalStateCache.total_tasks || 0);
    const isFinished = globalStateCache.finished
        ? Boolean(globalStateCache.finished[selectedStudentIp])
        : false;
    const actionsDisabled = !globalStateCache.lesson_started || studentTaskTotal === 0 || isFinished;
    if (acceptBtn) acceptBtn.disabled = actionsDisabled;
    if (rejectBtn) rejectBtn.disabled = actionsDisabled;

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

                if (nameEl && data.names[ip]) nameEl.textContent = data.names[ip];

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

document.addEventListener('DOMContentLoaded', () => {
    const previewBox = document.getElementById('globalCodePreview');
    if (previewBox) {
        previewBox.addEventListener('input', () => {
            isPreviewDirty = (previewBox.value !== lastServerCodeForSelected);
        });
    }
    initTeacherPyodide();
    refreshStatus();
    setInterval(refreshStatus, 1000);
});
