# ServerBackupImport für Endcord Mobile / Revenge-Plugin-Lader

## Installation

1. Lade `manifest.json` und `index.js` in das Stammverzeichnis deines öffentlichen GitHub-Repositories hoch. Beide Dateien müssen nebeneinander liegen.
2. Warte, bis GitHub die Dateien veröffentlicht hat. Prüfe, dass diese Datei im Browser gültiges JSON anzeigt: `https://raw.githubusercontent.com/sogehtfortnite/Serverimport/main/manifest.json`.
3. Öffne in Endcord **Einstellungen → Endcord → Plugins → + / Install a plugin**.
4. Füge als Basisadresse (mit abschließendem `/`) ein: `https://raw.githubusercontent.com/sogehtfortnite/Serverimport/main/`
5. Installiere das Plugin, aktiviere es und lade Endcord neu, falls es nicht sofort erscheint.

## Benutzung

1. Öffne im Zielserver einen Textkanal und lade die `endcord-server-backup`-JSON-Datei als normalen Discord-Dateianhang hoch.
2. Halte links in der Serverleiste das Zielserver-Icon gedrückt.
3. Wähle **Import server backup** und bestätige erst nach Prüfung der Zusammenfassung.

Das Plugin sucht in den letzten 50 Nachrichten des aktuell geöffneten Kanals nach der neuesten JSON-Datei.

## Was importiert wird

- Rollen (außer `@everyone` und verwaltete Rollen)
- Kategorien, Textkanäle und Sprachkanäle
- Rollenbasierte Permission-Overwrites, soweit die zugehörige Rolle erstellt werden konnte

Vorhandene Rollen und Kanäle werden nicht gelöscht oder überschrieben. Mitgliederbezogene Overwrites und andere Kanaltypen werden ausgelassen. Bei bereits vorhandenen Namen können Duplikate entstehen. Auf dem Zielserver sind die passenden Verwaltungsrechte erforderlich.

## Wichtiger Testhinweis

Das Paket ist im Vendetta-kompatiblen Legacy-Pluginformat aufgebaut, das Endcord Mobile für externe Plugins unterstützt. Der JavaScript-Code wurde syntaktisch geprüft und gegen simulierte Discord-/Plugin-APIs getestet, aber nicht auf einem echten Android-Gerät mit deiner konkreten Endcord-/Discord-Version ausgeführt. Vor dem Einsatz bitte zuerst auf einem Testserver probieren. Externe Plugins laufen mit Zugriff auf den Discord-Client; installiere nur Code, dem du vertraust.
