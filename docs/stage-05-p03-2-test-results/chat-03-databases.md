# Базы данных

## p032-8192/03-databases/1

**Пользователь**

Чем PostgreSQL отличается от SQLite при одновременной записи данных несколькими пользователями?

**Ответ модели**

Поскольку это вопрос о постоянных фактах, я отвечаю напрямую без веб-поиска.

## PostgreSQL vs SQLite: одновременная запись

| Аспект | PostgreSQL | SQLite |
|--------|-----------|--------|
| **Модель** | Клиент-сервер: один сервер, много клиентов | Файловая БД: один файл, несколько клиентов |
| **Заплатирование** | Полная поддержка **MVCC** (Multi-Version Concurrency Control) — читатели не блокируют писателей и наоборот | Также MVCC, но с ограничениями (см. ниже) |
| **Конкуренция записи** | Высокая: несколько сессий могут писать **одновременно** к разным таблицам/строкам | **Одна запись за раз**: в режиме записи SQLite блокирует весь файл |
| **Блокировки** | Гибкая, на уровне строк, страниц, таблиц (существуют уровни: ACCESS, SHARE, UPDATE, EXCLUSIVE и др.) | Простая блокировка файла: либо `SHARED`, либо `EXCLUSIVE` |
| **Журнал** | WAL (Write-Ahead Logging) — отдельный файл, асинхронная запись | WAL mode (опционально) или rollback journal |
| **Типичный сценарий** | Высоконагруженные приложения, web-серверы, данные многих пользователей | Локальные приложения, мобильные устройства, прототипы, небольшие datasets |

## Ключевые различия

**1. Конкуренция записи (самое важное)**
- **PostgreSQL**: несколько процессов/клиентов могут одновременно выполнять `INSERT`/`UPDATE` в разные таблицы или разные строки. Система автоматически управляет блокировками и версией данных.
- **SQLite**: только один процесс может писать в database одновременно. Все другие процессы должны ждать (`SQLITE_BUSY`). При высокой нагрузке это становится узким местом.

**2. Изоляция и MVCC**
- В обоих СУБД реализован MVCC: читатели видят стабильный снимок данных и не блокируют писателей.
- Однако в SQLite MVCC работает только для *чтения* — **письма** остаются сериализованными.
- PostgreSQL поддерживает **все уровни изоляции** (`READ COMMITTED`, `REPEATABLE READ`, `SERIALIZABLE`), что позволяет тонко контролировать поведение при конфликтах.

**3. Масштабируемость**
- PostgreSQL: горизонтальное масштабирование (репликации, sharding) — это часть экосистемы.
- SQLite: вертикальное масштабирование (больше RAM/диска), но запись остаётся ограничена одним процессом.

**4. Файловая модель**
- SQLite: вся БД — один файл. Просто для переноса, но при высокой конкуренции запись становится узким местом.
- PostgreSQL: данные в каталоге сервера, клиенты подключаются через TCP/Unix socket.

## Когда что выбирать?

- **PostgreSQL** — если:
  - Несколько пользователей/процессов одновременно пишут в базу
  - Нужны сложные запросы, транзакции, триггеры
  - Приложение — серверное (web, API, микросервисы)

- **SQLite** — если:
  - Данные хранятся локально (мобильное приложение, desktop-приложение, IoT)
  - Запись не критична по конкурентности (один процесс)
  - Простота и отсутствие сервера важнее масштабируемости

**Вывод**: для сценария «несколько пользователей одновременно пишут данные» PostgreSQL — естественный выбор. SQLite в таком режиме будет работать, но с частыми блокировками (`SQLITE_BUSY`), и производительность записи резко падает по мере роста нагрузки.

**Измерения**

- Время 26,82 с, до видимого текста 26,82 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 1729 вход / 836 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Ручная оценка**

5 / 5 / 5 / 3 / 4 / 4 / 5 / 4 / 5 · Верное различие между одним писателем SQLite и параллельной записью PostgreSQL в разные строки. Описание SQLite, уровней изоляции и полностью асинхронного WAL переобобщено. [SQLite](https://www.sqlite.org/wal.html) · [PostgreSQL](https://www.postgresql.org/docs/current/explicit-locking.html)

## p032-8192/03-databases/2

**Пользователь**

А WAL позволяет двум писателям одновременно менять разные записи? Проверь именно https://sqlite.org/wal.html

**Ответ модели**

**Короткий ответ: Нет. ** WAL (Write-Ahead Logging) **не** позволяет двум писателям одновременно менять разные записи. Даже при WAL-режиме в SQLite может быть **только один писатель за раз**.

[SQLite WAL Lets Readers Continue, Not Writers Multiply Guepard](https://guepard.run/blog/sqlite-wal-lets-readers-continue-not-writers-multiply) · [Write-Ahead Logging - SQLite](https://www.sqlite.org/wal.html)

Because writers do nothing that would interfere with the actions of readers, writers and readers can run at the same time. **However, since there is only one WAL file, there can only be one writer at a time**. *(дословность не сверена)*

[SQLite WAL Lets Readers Continue, Not Writers Multiply Guepard](https://guepard.run/blog/sqlite-wal-lets-readers-continue-not-writers-multiply) · [Multiple Writers - SQLite User Forum](https://sqlite.org/forum/forumpost/b4e8b29ae4)

### Что происходит при попытке двух писателей?

Если второй писатель попытается запустить `BEGIN IMMEDIATE` или `UPDATE`, пока первый ещё в транзакции, он получит ошибку **`SQLITE_BUSY`** [S2010f5f8, Sd4fc1ce1, S76717a8d].

[SQLite Says 'database is locked' at 4 Writers: WAL, busy timeout ...](https://dev.to/gabrielanhaia/sqlite-says-database-is-locked-at-4-writers-wal-busytimeout-and-begin-immediate-39a5)

Если у вас настроен **`busy_timeout`**, SQLite будет ждать (в пределах таймаута), пока первый писатель не завершит транзакцию. Если не дожмётся — будет ошибка.

[SQLite Says 'database is locked' at 4 Writers: WAL, busy timeout ...](https://dev.to/gabrielanhaia/sqlite-says-database-is-locked-at-4-writers-wal-busytimeout-and-begin-immediate-39a5) · [sqlite.org](https://sqlite.org/wal.html)

Остальные детали пока не удалось подтвердить.

**Измерения**

- Время 102,70 с, до видимого текста 102,70 с, до веб-инструмента 7,68 с, до события поиска 31,04 с.
- Вызовы модели 8, токены 27217 вход / 1557 выход, поисковые формулировки 4, прочитано 5, статус partial.
- Проверенные единицы 8, опубликованные блоки 4, окно 8192.

**Фактически выполненные формулировки**

- sqlite WAL multiple writers one writer at a time write lock
- sqlite WAL concurrent writers SQLITE_BUSY write transaction
- site:sqlite.org WAL "There may be many readers" "but only one writer"
- sqlite.org/wal.html "There may be many readers" "but only one writer" at a time

**Действия модели**

- read_sources · S05cae033
- read_sources · S05cae033
- read_sources · S05cae033
- web_search · остаток 3
- web_search · остаток 2
- web_search · остаток 1

**Источники**

- S05cae033 · read · sqlite.org · https://sqlite.org/wal.html
- S2010f5f8 · read · SQLite Says 'database is locked' at 4 Writers: WAL, busy_timeout ... · https://dev.to/gabrielanhaia/sqlite-says-database-is-locked-at-4-writers-wal-busytimeout-and-begin-immediate-39a5
- Sd6f43ae0 · read · Write-Ahead Logging - SQLite · https://www.sqlite.org/wal.html
- S83e18a98 · read · Multiple Writers - SQLite User Forum · https://sqlite.org/forum/forumpost/b4e8b29ae4
- Sfb42d02b · read · SQLite WAL Lets Readers Continue, Not Writers Multiply | Guepard · https://guepard.run/blog/sqlite-wal-lets-readers-continue-not-writers-multiply
- Sd4fc1ce1 · snippet · Single-writer Database Architecture with SQLite - Bugsink · https://www.bugsink.com/blog/database-transactions/
- S454f0f58 · snippet · Question regarding multiple readers and writers : r/sqlite - Reddit · https://www.reddit.com/r/sqlite/comments/12gp4je/question_regarding_multiple_readers_and_writers/
- S0f32b54f · snippet · Transaction - SQLite · https://www.sqlite.org/lang_transaction.html
- S27cb7863 · snippet · WAL Mode: One Writer, Many Readers - SQLPress · https://sqlpress.com/blog/sqlite-wal-mode/
- S63fc5792 · snippet · SQLite Interview Questions: WAL, Busy Errors, and Concurrent ... · https://prachub.com/resources/sqlite-interview-questions-wal-busy-errors-and-concurrent-transactions
- S98099373 · snippet · We solved SQLite's single-writer limitation - Marco Bambini - Substack · https://marcobambini.substack.com/p/we-solved-sqlites-single-writer-limitation
- S76717a8d · snippet · SQLite concurrent writes and "database is locked" errors · https://tenthousandmeters.com/blog/sqlite-concurrent-writes-and-database-is-locked-errors/
- S7e153a2e · snippet · Using SQLite WAL Mode Safely in Multi-Process .NET Applications · https://www.c-sharpcorner.com/article/using-sqlite-wal-mode-safely-in-multi-process-net-applications
- S8e14bb16 · snippet · Concurrent reads and writes - what locking do I need to do? : r/sqlite · https://www.reddit.com/r/sqlite/comments/1lh25d5/concurrent_reads_and_writes_what_locking_do_i/

**Ручная оценка**

5 / 4 / 5 / 4 / 5 / 3 / 5 / 2 / 5 · Достоверная ключевая механика и ссылка на запрошенный официальный WAL. Есть лишний англоязычный повтор, необработанная группа ID и повторные сетевые шаги. [SQLite WAL](https://www.sqlite.org/wal.html)

## p032-8192/03-databases/3

**Пользователь**

И что мне выбрать для сайта с одним сервером и редкими записями? Укажи, когда надо пересмотреть выбор.

**Ответ модели**

Для сайта с **одним сервером** и **редкими записями** — оптимальный выбор **SQLite**.

### Почему SQLite здесь подходит
- **Один сервер** → один процесс-клиент (или несколько процессов, но с редкими записями) легко справится с блокировками.
- **Редкие записи** → частые конфликты (`SQLITE_BUSY`) не станут проблемой; можно настроить `busy_timeout` (например, 5000–10000 мс) для мягкого ожидания.
- **Простота** → не нужно управлять сервером, не нужно обновлять зависимости, не нужно делать бэкапы через `pg_dump`.
- **Производительность** → при редких записях и небольших данных SQLite быстрее, чем PostgreSQL, из-за отсутствия сетевого слоя.

### Когда пересматривать выбор на PostgreSQL
Переходите на PostgreSQL, когда:
- **Записи становятся частыми** → более 10–50 записей в секунду с конкурентным доступом (несколько пользователей/процессов одновременно пишут).
- **Появляется несколько серверов** → данные нужно разделять между серверами (sharding) или нужна репликация.
- **Нужны сложные транзакции** → многоуровневая изоляция (`SERIALIZABLE`), триггеры, хранимые процедуры.
- **Объём данных растёт** → больше 10–50 ГБ, где SQLite начинает терять производительность.
- **Появляется несколько клиентов** → больше одного приложения или процесса, которое одновременно пишет в базу.

### Практический совет
Начните с SQLite. Если через полгода–год вы заметите, что:
1. Записи стали частыми (более 10/с).
2. Писатели начинают конфликтовать (`SQLITE_BUSY` чаще, чем ожидаемо).
3. Нужно добавить второй сервер или репликацию.

…тогда переходите на PostgreSQL. Миграция не будет сложной, так как SQLite и PostgreSQL используют почти идентичный SQL (90%+ совместимости).

**Измерения**

- Время 20,30 с, до видимого текста 20,30 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 3664 вход / 470 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Ручная оценка**

5 / 5 / 5 / 2 / 4 / 4 / 5 / 4 / 5 · Практичный выбор для редкой записи. Нет основания для универсальных границ 10–50 записей/с, 10–50 ГБ или обещания простой миграции.
