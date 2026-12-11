---
description: Правила авто-релиза проекта ЛЭТИ Пульс (etu-pulse-pwa) в GitHub
---

# Правила проекта `etu-pulse-pwa`

После ЛЮБОГО изменения кода или конфигурации проекта самостоятельно, без дополнительных напоминаний:

1. Если изменялись файлы в `static/`, скопируй `static/*` в `android/app/src/main/assets/www/` и `ios/EtuPulse/www/`.
2. Добавь секцию `## vX.Y.Z` со списком изменений в `CHANGELOG.md`.
3. Повысь patch-версию (например, `1.0.0` -> `1.0.1`):
   - в `VERSION`;
   - в `android/app/build.gradle.kts` (`versionCode` +1, `versionName`);
   - в `ios/project.yml` (`CURRENT_PROJECT_VERSION` +1, `MARKETING_VERSION`).
4. Выполни в корне проекта (используя `git` или `C:\Program Files\Git\cmd\git.exe`):
   - `git add -A`
   - `git commit -m "vX.Y.Z: <краткое описание изменений>"`
   - `git tag vX.Y.Z`
   - `git push origin main --tags`
