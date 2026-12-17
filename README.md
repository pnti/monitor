### Prezentacja aplikacji

Prosta aplikacja Flask do prowadzenia lekcji programowania w Pythonie w sieci lokalnej (wyświetlanie zadań, uruchamianie kodu przez Pyodide, odbieranie i ocenianie rozwiązań, archiwizacja prac oraz zapisywanie stanu lekcji).

Zadania, tagi, lista uprawnionych uczniów, bieżący stan stanowisk i historia zapisywane są w lokalnej bazie SQLite (`lekcja.db`).

### Konfiguracja i uruchamianie

* Domyślny adres nasłuchiwania: `0.0.0.0:5000` (panel ucznia pod `/`, panel nauczyciela pod `/teacher`).
* Domyślna pula dozwolonych adresów IP w `app.py`:
  * uczniowie: `192.169.0.101`–`192.169.0.118`,
  * nauczyciel: `192.169.0.201`,
  * lokalnie: `127.0.0.1`.
* Domyślne hasło panelu nauczyciela: `rabarbar` (można nadpisać zmienną środowiskową `TEACHER_PASSWORD`).
* Aby sesja nauczyciela nie wygasała po restarcie serwera, można ustawić zmienną środowiskową `SECRET_KEY`.
* Panel ucznia i nauczyciela ładują Pyodide `v0.26.1` z CDN (`cdn.jsdelivr.net`).

### Panele administracyjne

* `/admin/users` — lista uprawnionych uczniów (imię i nazwisko oraz opcjonalny alias).
* `/admin/tasks` — bank zadań i tagów.
* `/admin/history` — archiwum zaakceptowanych rozwiązań.
* `/admin/lessons` — zapisywanie i wczytywanie stanu lekcji (dostępne, gdy lekcja nie jest uruchomiona lub została wstrzymana).

### Skrypty startowe

Skrypty automatycznie tworzą środowisko wirtualne `env`, instalują `flask` i uruchamiają `app.py`:

* Windows: `uruchom.bat` (wywołuje `uruchom.ps1`),
* Linux / macOS: `uruchom.sh`.
