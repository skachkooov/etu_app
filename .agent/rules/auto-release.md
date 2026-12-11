---
trigger: always_on
description: Автоматическая публикация новых версий проекта etu-pulse-pwa в GitHub
---

# Автоматическая публикация версий (Auto-Release)

После ЛЮБОГО внесения изменений в код или конфигурацию проекта `etu-pulse-pwa` ты ОБЯЗАН самостоятельно, без дополнительных напоминаний пользователя, выполнить полный цикл релиза:

1. **Синхронизация общих веб-ресурсов** (если менялись файлы в `static/`):
   - Скопируй все файлы из `static/` в `android/app/src/main/assets/www/` и `ios/EtuPulse/www/`.
2. **Повышение номера версии** (например, `1.0.0` -> `1.0.1`):
   - Обнови файл `VERSION` (новая версия `X.Y.Z`).
   - В `android/app/build.gradle.kts` увеличь `versionCode` на `1` и обнови `versionName = "X.Y.Z"`.
   - В `ios/project.yml` увеличь `CURRENT_PROJECT_VERSION` на `1` и обнови `MARKETING_VERSION: "X.Y.Z"`.
3. **Коммит, тег и отправка в GitHub** (используя `git` из PATH или `C:\Program Files\Git\cmd\git.exe`):
   - `git add -A`
   - `git commit -m "vX.Y.Z: <краткое описание изменений>"`
   - `git tag vX.Y.Z`
   - `git push origin main --tags`

Это гарантирует, что GitHub Actions (`.github/workflows/build-mobile.yml`) автоматически соберёт свежие `EtuPulse.apk` и `EtuPulse.ipa`.
