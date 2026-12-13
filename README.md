# GM Hub (ядро + подмодули) (v14)

Сборка для Foundry VTT 14.371 и dnd5e 6.1.2, правила PHB 2014.
ID модуля: `gm-hub`. Текущая версия: 2.4.0.

## Установка и обновление

В Setup → Add-on Modules → Install Module вставь в Manifest URL:

```text
https://github.com/Egorsly/foundry-gm-hub/releases/latest/download/module.json
```

После первой установки дальнейшие версии доступны через Update в Foundry.
Если модуль раньше установлен вручную, один раз установи его по этой ссылке,
чтобы сохранить адрес обновлений. Перед установкой сохрани копию User Data.
Для первого прогона используй отдельный стенд v14.

ZIP и манифест каждой версии находятся в [Releases](https://github.com/Egorsly/foundry-gm-hub/releases).
Это публикация имеющихся исходников; игровые проверки в Foundry пока не подтверждены.

Требуется socketlib. API: `hub.invoke()`, `hub.mod()` (асинхронно), `hub.lib()` (синхронно), `hub.settings()`.
