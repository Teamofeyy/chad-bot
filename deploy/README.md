# Развёртывание на Debian 13

Для пилота подойдёт VPS x86-64 с 2 vCPU, 4 ГБ RAM, 40–60 ГБ SSD и публичным IPv4. На VPS работают готовые контейнеры. Все сборки выполняются в GitHub Actions. Переход на 8 ГБ имеет смысл при нехватке памяти на реальной нагрузке. PostgreSQL и RustFS хранят данные на том же сервере. Перед загрузкой учебных материалов настрой резервное копирование базы и объектов за пределы VPS.

Сразу после выдачи VPS проверь исходящее HTTPS-соединение с Bot API. Если `curl` ещё отсутствует, запусти его из Nix. Отдельно проверь Mini App с телефона в сети, которой пользуются студенты.

```sh
nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#curl -c \
  curl -sS --max-time 10 -o /dev/null -w '%{http_code}\n' https://api.telegram.org/
```

## Сервер, домен и SSH

На Debian 13 нужен многопользовательский Nix. Workflow по SSH запускает скрипт установки. Nix ставит Docker Engine и Compose из зафиксированного `nixpkgs` в `/nix/var/nix/profiles/chad-bot`, а systemd запускает `chad-bot-docker.service`. Сделано по схеме TurNavigator. [Установка Nix](https://nixos.org/download/) · [TurNavigator](https://github.com/Teamofeyy/TurNavigator/tree/main/deploy/debian)

На VPS под `root` проверь, что многопользовательский Nix готов. GitHub Actions подключается под `root`, чтобы установить и включить сервис Docker. Используй отдельный SSH-ключ для этого VPS.

```bash
/nix/var/nix/profiles/default/bin/nix --version
systemctl is-active nix-daemon.socket
```

Открой `80/tcp` и `443/tcp` для Caddy и выбранный SSH-порт для GitHub-hosted runner. Направь DNS-запись `A` домена Mini App на публичный IPv4 сервера. Добавляй `AAAA`, если сервер принимает соединения на этом IPv6. Для первого запуска используй прямую DNS-запись до VPS. Caddy получает и обновляет сертификаты автоматически. [Условия выпуска сертификатов](https://caddyserver.com/docs/automatic-https)

На своей машине создай ключ CI, добавь публичную часть к разрешённым ключам `root` и проверь вход. В примере подставь IP своего VPS. Используй уже созданный ключ CI, если он есть.

```sh
ssh-keygen -t ed25519 -N '' -f ~/.ssh/chad-bot-deploy
printf 'restrict %s\n' "$(cat ~/.ssh/chad-bot-deploy.pub)" |
  ssh root@203.0.113.10 'umask 077 && install -d -m 700 "$HOME/.ssh" && cat >> "$HOME/.ssh/authorized_keys"'
ssh -T -o BatchMode=yes -o IdentitiesOnly=yes -i ~/.ssh/chad-bot-deploy root@203.0.113.10 'id -un'
```

Ключ CI даёт доступ уровня root. Опция `restrict` отключает пробросы и PTY. Если отключаешь вход по паролю, сначала проверь отдельное подключение личным ключом и ключом CI и держи исходную SSH-сессию открытой.

Из доверенной консоли провайдера возьми SSH-ключ хоста. Замени `203.0.113.10` на точное значение `VPS_HOST`. Если SSH-порт отличается от `22`, используй `[203.0.113.10]:2222` с фактическим портом. Скопируй вывод целиком в `VPS_KNOWN_HOSTS`.

```sh
awk -v host='203.0.113.10' '{print host, $1, $2}' /etc/ssh/ssh_host_ed25519_key.pub
```

## Настройки GitHub Actions

Создай репозиторий образа в Docker Hub и получи токен записи через **Account settings → Personal access tokens**. Если образ приватный, создай отдельный токен чтения. Токен бота выдаёт `@BotFather`. Чтобы узнать числовой ID администратора, отправь `/start` новому боту из личного чата и посмотри `message.chat.id` в `getUpdates`. Если у бота ранее был webhook, удали его и останови другие копии бота до запуска. [Docker Hub](https://docs.docker.com/security/access-tokens/personal-access-tokens) · [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)

В GitHub открой **Settings → Secrets and variables → Actions**.

| Secrets | Значение |
| --- | --- |
| `DOCKERHUB_TOKEN` | Токен Docker Hub с правом записи образа |
| `DOCKERHUB_PULL_TOKEN` | Для приватного образа — отдельный токен с правом чтения для того же Docker Hub пользователя |
| `VPS_SSH_PRIVATE_KEY` | Содержимое `~/.ssh/chad-bot-deploy` целиком |
| `VPS_KNOWN_HOSTS` | Проверенная строка ключа VPS в формате `known_hosts` |
| `TELEGRAM_BOT_TOKEN` | Токен от `@BotFather` |

| Variables | Значение |
| --- | --- |
| `DOCKERHUB_USERNAME` | Логин Docker Hub, которому выдан токен |
| `DOCKERHUB_IMAGE` | `namespace/chad-bot`, без тега |
| `VPS_HOST` | Публичный IP или DNS-имя для SSH |
| `VPS_PORT` | SSH-порт. По умолчанию `22` |
| `PUBLIC_URL` | Публичный адрес Mini App, например `https://mini.example.org` |
| `TELEGRAM_BOT_USERNAME` | Имя бота без `@` |
| `TELEGRAM_ADMIN_ID` | Числовой ID главного администратора и получателя предложений |

Pull request запускает проверки. Push в `main` или ручной запуск **CI and deploy** для `main` после проверок собирает образ `linux/amd64` и публикует его с тегом SHA коммита. Перед выкладкой workflow запускает этот образ по digest в отдельной сети и сверяет по HTTP содержимое и тип эмблемы, иконок и шрифтов. SSH-деплой стартует только после успешной проверки. Caddy принимает запросы на `80` и `443`. PostgreSQL, RustFS и порт приложения доступны в сети Compose.

Чтобы повторить проверку с локальной сборкой, запусти из корня репозитория:

```bash
docker buildx build --platform linux/amd64 --tag chad-bot:release-check --load .
bash deploy/test-image.sh chad-bot:release-check
```

При первом запуске скрипт создаёт `/root/chad-bot/.env` с правами `600`, генерирует пароль PostgreSQL и ключи RustFS. Следующие релизы используют этот же файл. Храни его вместе с резервными копиями: там находятся ключи к данным. Параметры Telegram и домена поступают из GitHub в каждом релизе.

Скрипт ждёт готовности контейнеров и проверяет `/health` через локальный Caddy с публичным сертификатом. При сбое он восстанавливает предыдущий успешный релиз, если тот есть. Именованные тома PostgreSQL, RustFS и Caddy используются всеми релизами. Откат приложения использует текущие данные из этих томов.

## Массовый импорт

Положи оригиналы в `materials/` рядом с `deploy/`. Строки [catalog.tsv](catalog.tsv) задают ID предмета, тему, путь относительно `materials/` и необязательное имя для скачивания. Столбцы разделены табуляцией.

```bash
bash deploy/import-materials.sh root@vps.example -i ~/.ssh/chad-bot-deploy
```

Замени `root@vps.example` на SSH-адрес VPS. Скрипт передаёт файлы по SSH и удаляет временные копии после обработки. Валидные файлы сразу публикуются, ошибки отдельных файлов выводятся в конце в общем счётчике. Частичный импорт завершается с ненулевым кодом. Повторный запуск пропускает уже импортированные файлы и сохраняет их текущую видимость.

## Проверка после первого деплоя

Проверь сертификат и доступность снаружи, затем открой Mini App из Telegram с аккаунтов студента и администратора.

```sh
curl -fsS https://mini.example.org/health
```

Проверь цепочку загрузки, сообщения админу, публикации, скачивания и скрытия. При сбое первого запуска логи доступны под `root`. Вместо `release.XXXXXXXX` подставь каталог нужной попытки из `~/chad-bot`.

```sh
cd ~/chad-bot
release=release.XXXXXXXX
/nix/var/nix/profiles/chad-bot/bin/docker compose -p chad-bot --env-file .env --env-file "$release/image.env" \
  -f "$release/compose.yaml" logs --tail 100 app caddy postgres rustfs
```

Если установка Docker не дошла до запуска Compose, открой `journalctl -u chad-bot-docker.service -n 100` под `root`.
