<div align="center">

<img src="packages/web/public/icon-512.png" alt="" width="112">

# Plastic Barrel

**Веде вашу ферму 3D-принтерів, щоб ви ходили до неї лише тоді, коли є по що.** 🖨️🐈

🇬🇧 [English](README.md) · 🇺🇦 **Українська**

[![Klipper + Moonraker](https://img.shields.io/badge/Klipper-Moonraker-D9B064?style=for-the-badge&labelColor=181A1F)](https://www.klipper3d.org/)
[![Docker: amd64, arm64](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-4C9BE8?style=for-the-badge&logo=docker&logoColor=white&labelColor=181A1F)](#-встановлення-за-десять-хвилин)
[![AGPL-3.0](https://img.shields.io/badge/%D0%BB%D1%96%D1%86%D0%B5%D0%BD%D0%B7%D1%96%D1%8F-AGPL--3.0-5FBF8F?style=for-the-badge&labelColor=181A1F)](LICENSE)

[📖 Документація](https://obramko.github.io/plastic-barrel/uk/) · [🚀 Встановлення](#-встановлення-за-десять-хвилин) · [🧩 Плагін для OrcaSlicer](https://obramko.github.io/plastic-barrel/uk/getting-started/orcaslicer-plugin) · [🤝 Як долучитися](CONTRIBUTING.md)

<img src="docs/user/screenshots/uk/farm-overview.png" alt="Сторінка «Ферма»: згори наступний обхід, під ним принтер, який треба перевірити, і чотири принтери з їхнім поступом" width="900">

</div>

Plastic Barrel керує фермою 3D-принтерів на Klipper з Moonraker. Він працює на вашій власній машині, а люди на
фермі відкривають його в браузері, на комп'ютері чи телефоні.

## 🐾 Для кого це

Для невеликих ферм, де люди, які знімають друк, мають ще й іншу роботу. До принтерів вони підходять час від
часу, і менеджер планує навколо цих обходів: каже, коли прийти, щоб за один раз зняти друк із кількох принтерів
і щоб жоден не чекав годинами з готовою плитою.

Менеджер перевірено під навантаженням: 60 симульованих принтерів на ресурсах сервера з 4 ядрами і 8 ГБ пам'яті.
Меншій фермі вистачить Raspberry Pi. 🍓

## ✨ Що він уміє

| | |
|---|---|
| 👀 **Уся ферма на одній сторінці** | Що друкує кожен принтер, коли закінчить і до якого треба підійти зараз |
| 🚶 **Обходи** | Принтери, що закінчують приблизно в один час, складаються в один обхід, і видно, коли йти |
| 📋 **Черги** | Щойно друк знято, з ваших черг стартує наступна плита |
| 📦 **Замовлення** | Деталі з кожної плити зараховуються замовленню, для якого їх друкували |
| 🛟 **Перевірки** | Принтер, за яким ферма не могла стежити, наприклад після вимкнення світла, чекає, доки його хтось огляне |
| 💬 **Боти в чаті** | Telegram або Google Chat: нагадування, збої та кнопки, щоб зняти друк |
| 📟 **Кіоск** | Сенсорний екран біля принтерів |
| 🧵 **Котушки** | Облік котушок і філаменту разом зі Spoolman |
| 🧩 **Слайсер** | Плагін для OrcaSlicer надсилає нарізані файли просто на ферму |
| 🌍 **Дві мови** | Українська й англійська |

> [!NOTE]
> Саме собою нічого не друкується, доки ви не дозволите: новий принтер починає в ручному режимі, а планувальник
> після встановлення вимкнено.

## 📸 Як це виглядає

<table>
<tr>
<td width="50%"><img src="docs/user/screenshots/uk/print-schedule.png" alt="Розклад друку: що друкує кожен принтер удень і вночі"><br>🗓️ Розклад друку на день і ніч</td>
<td width="50%"><img src="docs/user/screenshots/uk/queues-list.png" alt="Черги: ручна, денна й нічна"><br>📋 Черги на день, на ніч і на решту</td>
</tr>
<tr>
<td><img src="docs/user/screenshots/uk/kiosk-overview.png" alt="Кіоск: наступний обхід і принтери, до яких треба підійти"><br>📟 Кіоск біля принтерів</td>
<td align="center"><img src="docs/user/screenshots/uk/farm-phone.png" alt="Сторінка «Ферма» на телефоні" width="220"><br>📱 Ферма в телефоні</td>
</tr>
</table>

## 🚀 Встановлення за десять хвилин

> [!IMPORTANT]
> Перший реліз, `v0.1.0`, ще не вийшов, тож завантаження нижче поки не працюють. До того часу
> [зберіть менеджер із коду](https://obramko.github.io/plastic-barrel/uk/getting-started/install#як-зібрати-менеджер-із-коду).

Потрібна машина з Linux, яка не вимикається, з [Docker Engine](https://docs.docker.com/engine/install/) і його
плагіном Compose, і принтери, до яких вона дістає мережею за IP-адресою. Образи є для `linux/amd64` і
`linux/arm64`. Виконуйте команди як користувач із групи `docker` або через `sudo`.

1. 📥 Створіть теку й завантажте файл Compose і приклад налаштувань найновішого релізу:

   ```sh
   mkdir plastic-barrel && cd plastic-barrel
   curl -fLO https://github.com/Obramko/plastic-barrel/releases/latest/download/docker-compose.yml
   curl -fL -o .env.example https://github.com/Obramko/plastic-barrel/releases/latest/download/env.example
   ```

2. 🔑 Створіть файл налаштувань із двома новими секретами:

   ```sh
   cp .env.example .env
   sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
   sed -i "s|^PB_SECRET_KEY=.*|PB_SECRET_KEY=$(openssl rand -base64 32)|" .env
   chmod 600 .env
   ```

   Збережіть копію `PB_SECRET_KEY` не на цій машині. Ним зашифровано API-ключі принтерів, тож без нього
   резервна копія бази марна.

3. 👤 Відкрийте `.env` і впишіть ім'я першого адміністратора та пароль, щонайменше 8 символів, у
   `PB_BOOTSTRAP_ADMIN` і `PB_BOOTSTRAP_PASSWORD`.

4. ▶️ Запустіть:

   ```sh
   docker compose up -d --wait
   ```

5. 🎉 Відкрийте `http://<machine>:8080` і увійдіть. Потім очистьте в `.env` два рядки адміністратора й виконайте
   ту саму команду ще раз.

Подробиці є на сторінці [Встановлення менеджера](https://obramko.github.io/plastic-barrel/uk/getting-started/install), а про HTTPS, резервні копії
й оновлення розповідає сторінка [Ферма в Docker Compose](https://obramko.github.io/plastic-barrel/uk/running-the-server/docker-compose).

> [!WARNING]
> Не відкривайте порт 8080 в інтернет.

## 📚 Що почитати

- 📖 [Документація](https://obramko.github.io/plastic-barrel/uk/) українською та [англійською](https://obramko.github.io/plastic-barrel/). Вона є й у кожній встановленій фермі за
  адресою `/docs`: її відкриває пункт **Довідка** в меню.
- 🏗️ Як це зроблено (англійською): [архітектура](docs/architecture.md) і
  [задум](docs/superpowers/specs/2026-10-25-farm-manager-design.md).
- 🤝 [Як долучитися](CONTRIBUTING.md) і 🤖 [AGENTS.md](AGENTS.md) для агентів, що пишуть код (англійською).
- 🔒 [Повідомте про проблему з безпекою](SECURITY.md) приватно (англійською).

## 🌱 Стан проєкту

Проєкт молодий. Подекуди ще шорсткувато, тож робіть резервну копію перед оновленням і спершу читайте опис
релізу.

## ⚖️ Ліцензія

[AGPL-3.0](LICENSE)
