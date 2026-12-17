let currentTaskId = document.body.getAttribute('data-task-id') || null;
let pyodideInstance = null;
let isAlreadyRejected = false;
let lastProgressState = document.body.getAttribute('data-progress') === '1';

async function initPyodide() {
    const outputBox = document.getElementById('output');
    try {
        pyodideInstance = await loadPyodide();
        if (outputBox) outputBox.innerText = "Środowisko Python gotowe.";
    } catch (err) {
        if (outputBox) outputBox.innerText = "Błąd silnika: " + err;
    }
}

async function runPythonCode() {
    if (!pyodideInstance) {
        alert("Ładowanie Pythona...");
        return;
    }
    const code = document.getElementById('studentCode').value;
    const outputBox = document.getElementById('output');
    outputBox.innerText = "Uruchamianie...\n";
    try {
        pyodideInstance.runPython(`import sys, io; sys.stdout = io.StringIO()`);
        await pyodideInstance.runPythonAsync(code);
        const stdout = pyodideInstance.runPython("sys.stdout.getvalue()");
        outputBox.innerText = stdout ? stdout : "Program zakończył działanie poprawnie.";
        outputBox.style.color = "#fff";
    } catch (err) {
        outputBox.innerText = err.message;
        outputBox.style.color = "#ff6b6b";
    }
}

function renderRejectionBanner(container, msg) {
    if (!container) return;
    container.textContent = '';
    if (!msg) return;

    const banner = document.createElement('div');
    banner.className = 'rejection-banner';
    const title = document.createElement('strong');
    title.textContent = 'Do poprawy:';
    banner.appendChild(title);
    banner.appendChild(document.createElement('br'));
    const body = document.createElement('span');
    body.style.whiteSpace = 'pre-wrap';
    body.textContent = msg;
    banner.appendChild(body);
    container.appendChild(banner);
}

function syncHelpButton(helpBtn, isHelping, shouldShow) {
    if (!helpBtn) return;
    if (shouldShow) {
        helpBtn.classList.remove('hidden');
    } else {
        helpBtn.classList.add('hidden');
    }
    helpBtn.textContent = isHelping ? "CZEKAJ" : "POMOC";
    if (isHelping) {
        helpBtn.classList.add('active');
    } else {
        helpBtn.classList.remove('active');
    }
}

function fetchStatus() {
    fetch('/student_status')
    .then(res => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    })
    .then(data => {
        if (data.task_id === "register") {
            window.location.reload();
            return;
        }

        const mainBtn = document.getElementById('mainBtn');
        const helpBtn = document.getElementById('helpBtn');
        const runBtn = document.getElementById('runBtn');
        const studentCode = document.getElementById('studentCode');
        const taskContainer = document.querySelector('.task-container');
        const bannerContainer = document.getElementById('rejectionBannerContainer');
        const workspace = document.getElementById('workspace');

        // 1. Zakończenie całego bloku zadań (treść pozostaje widoczna, znika kolumna robocza)
        if (data.task_id === "finished") {
            currentTaskId = "finished";
            document.body.setAttribute('data-task-id', 'finished');
            taskContainer.textContent = data.task_text;
            taskContainer.className = 'task-container task-finished';
            if (workspace) workspace.classList.add('hidden');
            renderRejectionBanner(bannerContainer, "");
            isAlreadyRejected = false;
            lastProgressState = false;
            return;
        }

        // 2. Blokada ekranu przed startem lekcji lub przy braku zadań
        if (data.task_id === "lock") {
            currentTaskId = "lock";
            document.body.setAttribute('data-task-id', 'lock');
            taskContainer.textContent = data.task_text;
            taskContainer.className = 'task-container task-locked';
            if (workspace) workspace.classList.add('hidden');
            renderRejectionBanner(bannerContainer, "");
            isAlreadyRejected = false;
            lastProgressState = false;
            return;
        }

        // 3. Aktywne zadanie — pokaż obszar roboczy i zsynchronizuj stan
        const isNewTask = (data.task_id !== currentTaskId);
        if (isNewTask) {
            currentTaskId = data.task_id;
            document.body.setAttribute('data-task-id', data.task_id);
            taskContainer.textContent = data.task_text;
            taskContainer.className = 'task-container';
            if (workspace) workspace.classList.remove('hidden');
            if (!data.progress && !data.rejection_msg) {
                studentCode.value = "";
            }
            isAlreadyRejected = false;
        } else {
            taskContainer.textContent = data.task_text;
            taskContainer.className = 'task-container';
            if (workspace) workspace.classList.remove('hidden');
        }

        // 4. Obsługa stanów: oczekiwanie na ocenę / odrzucone / aktywna praca
        if (data.progress === true) {
            if (data.code && (!studentCode.value || isNewTask)) {
                studentCode.value = data.code;
            }
            studentCode.disabled = true;
            mainBtn.disabled = true;
            runBtn.disabled = true;
            mainBtn.innerText = "OCZEKIWANIE NA OCENĘ";
            syncHelpButton(helpBtn, false, false);
            renderRejectionBanner(bannerContainer, "");
            isAlreadyRejected = false;
            lastProgressState = true;
        } else if (data.rejection_msg) {
            studentCode.disabled = false;
            runBtn.disabled = false;
            mainBtn.disabled = !data.submissions_allowed;
            mainBtn.innerText = data.submissions_allowed ? "WYŚLIJ POPRAWIONY KOD" : "PRZYJMOWANIE ZABLOKOWANE";
            syncHelpButton(helpBtn, Boolean(data.help_requested), true);
            renderRejectionBanner(bannerContainer, data.rejection_msg);

            if (!isAlreadyRejected) {
                if (data.code && studentCode.value !== data.code) {
                    studentCode.value = data.code;
                }
                isAlreadyRejected = true;
            }
            lastProgressState = false;
        } else {
            studentCode.disabled = false;
            runBtn.disabled = false;
            mainBtn.disabled = !data.submissions_allowed;
            mainBtn.innerText = data.submissions_allowed ? "WYŚLIJ DO OCENY" : "PRZYJMOWANIE ZABLOKOWANE";
            syncHelpButton(helpBtn, Boolean(data.help_requested), true);
            renderRejectionBanner(bannerContainer, "");
            if (lastProgressState && !isNewTask) {
                studentCode.disabled = false;
            }
            isAlreadyRejected = false;
            lastProgressState = false;
        }
    })
    .catch(err => console.error("Błąd pobierania statusu ucznia:", err));
}

function askHelp() {
    fetch('/need_help', { method: 'POST' })
    .then(res => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    })
    .then(data => {
        const btn = document.getElementById('helpBtn');
        syncHelpButton(btn, Boolean(data.is_helping), true);
    })
    .catch(err => console.error("Błąd zgłoszenia pomocy:", err));
}

function sendDone() {
    const codeValue = document.getElementById('studentCode').value.trim();
    if (!codeValue) {
        alert("Pole nie może być puste!");
        return;
    }

    if (confirm("Wysłać kod do oceny?")) {
        const body = new URLSearchParams();
        body.append('code', codeValue);
        fetch('/done', { method: 'POST', body: body }).then(res => {
            if (res.status === 403) alert("Przyjmowanie zablokowane!");
            else if (res.status === 400) alert("Nie można teraz wysłać zadania.");
            fetchStatus();
        });
    }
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
    attachTabIndentation(document.getElementById('studentCode'));
    initPyodide();
    fetchStatus();
    setInterval(fetchStatus, 1000);
});
