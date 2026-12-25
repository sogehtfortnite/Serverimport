# ServerBackupImport for Endcord Mobile

## Datei-Import
1. Installiere/aktiviere das Plugin.
2. Lade die `endcord-server-backup`-JSON-Datei als normalen Discord-Dateianhang in einen Kanal des **Zielservers** hoch.
3. Halte die Nachricht mit der Datei gedrückt.
4. Wähle **Import server backup**.

Das Plugin liest die JSON-Datei aus dem Discord-CDN-Anhang. Es benötigt daher keinen eigenen Android-Dateiauswahldialog.

## Verhalten
- Ergänzt Rollen, Kategorien und unterstützte Text-/Sprachkanäle.
- Löscht keine vorhandenen Inhalte.
- Überspringt `@everyone`, verwaltete Rollen und mitgliederbezogene Permission-Overwrites.
- Benötigt auf dem Zielserver die entsprechenden Verwaltungsrechte.
- Discord kann einzelne Aktionen wegen Rollen-Hierarchie, Serverlimits oder fehlender Rechte ablehnen.

## Installation / Status
Lege diesen Ordner in einem passenden Endcord-Mobile-Plugin-Repository unter
`bundle/src/plugins/serverBackupImport/` ab und baue/teste ihn gemäß der offiziellen Plugin-Dokumentation.

**Wichtig:** Dies ist ein Entwickler-Prototyp, kein verifiziertes Community-Plugin. Ich konnte ihn nicht gegen eine installierte Endcord-Version kompilieren oder live testen. Vor der Nutzung auf einem echten Server zuerst auf einem Testserver ausprobieren.
