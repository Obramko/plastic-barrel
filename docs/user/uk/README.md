---
title: Як користуватися plastic-barrel
description: Зміст документації для користувачів, від встановлення менеджера до роботи сервера.
translates: c7e59621d7afec74fd7698b541714b372e4260f5
---

# Як користуватися plastic-barrel

Ці сторінки для людей, які ведуть ферму в plastic-barrel: для власника, який її налаштовує, і для тих,
хто щодня працює з принтерами. Уперше читайте їх по порядку.

[English](../README.md)

## Початок роботи

Від нуля до першого друку.

1. [Що робить менеджер](getting-started/overview.md): як минає день на фермі і які слова вживають інші
   сторінки.
2. [Встановлення менеджера](getting-started/install.md): Docker Compose на одній машині і перший
   адміністратор.
3. [Налаштування ферми](getting-started/first-sign-in.md): перший вхід, мова й час, локації, місця і
   люди.
4. [Додайте принтери](getting-started/printers.md): Moonraker, профіль, місце, режим і перша перевірка.
5. [Підключіть Spoolman](getting-started/spoolman.md): котушки, філаменти й назви кольорів; не
   обов'язково.
6. [Налаштуйте бота в Telegram](getting-started/telegram-bot.md): повідомлення, нагадування й кнопки в
   Telegram; не обов'язково.
7. [Надсилання файлів зі слайсера](getting-started/slicer-address.md): адреса для слайсера під профіль
   принтера.
8. [Плагін для OrcaSlicer](getting-started/orcaslicer-plugin.md): файли стиснутими й частинами з
   OrcaSlicer 2.5; не обов'язково.
9. [Друк із менеджера](getting-started/first-print.md): від нарізаного файлу до друку і до деталей у
   їхній партії.

## Сервер

- [Ферма в Docker Compose](running-the-server/docker-compose.md): HTTPS, резервні копії, відновлення,
  оновлення, журнали.
- [Сховище файлів](running-the-server/file-storage.md): де лежать файли і як зробити їх резервну копію.
- [Ферма на Raspberry Pi](running-the-server/raspberry-pi.md): які налаштування варто змінити на ньому.
