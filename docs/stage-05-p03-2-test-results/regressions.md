# Регрессии и сопоставимые базовые прогоны

## p031-16384-cache/r-cache-first/1

**Пользователь**

Search the web for SQLite WAL concurrency official documentation. How many writers can work concurrently?

**Ответ модели**

Официально: в режиме WAL в SQLite **одновременно работает только один писатель**.

SQLite сериализует write-транзакции: в любой момент **ровно одна транзакция** держит write-замок, остальные писатели ждут. WAL убирает конфликт между читателями и писателем — **читатели не блокируют писателя, а писатель не блокирует читателей**, — но не убирает конфликт между несколькими писателями.

Если несколько процессов пытаются писать одновременно, они排队 за один lock; при превышении `busy_timeout` соединение получает `SQLITE_BUSY`. Для read-heavy сценариев (много запросов на чтение, редкие/короткие записи) WAL существенно улучшает конкурентность; для write-heavy — ограничение по одному писателю остаётся основным фактором.

[Runnable SQLite Docs: WAL & Concurrency - Coddy Tech](https://coddy.tech/docs/sqlite/wal-mode-and-concurrency) · [SQLite WAL Mode in Production APIs: Concurrency Limits](https://www.kunalganglani.com/blog/sqlite-production-api-wal) · [WAL Mode, Locking and Concurrency in SQLite – BackendSide Blog](https://backendside.com/blog/2026/10/27/sqlite-wal-mode-locking-concurrency/)

**Измерения**

- Время 18,03 с, до видимого текста 18,02 с, до веб-инструмента —, до события поиска 0,02 с.
- Вызовы модели 2, токены 3773 вход / 246 выход, поисковые формулировки 2, прочитано 5, статус completed.
- Проверенные единицы 1, опубликованные блоки 1, окно 16384.

**Фактически выполненные формулировки**

- SQLite WAL concurrency official documentation. How many writers can work concurrently?
- SQLite WAL documentation reference

**Источники**

- S4c6a0432 · read · Runnable SQLite Docs: WAL & Concurrency - Coddy Tech · https://coddy.tech/docs/sqlite/wal-mode-and-concurrency
- S69061841 · read · WAL Mode, Locking and Concurrency in SQLite – BackendSide Blog · https://backendside.com/blog/2026/10/27/sqlite-wal-mode-locking-concurrency/
- S649cb7d1 · read · DB-WAL File Format - SQLite Database Write-Ahead Log File · https://docs.fileformat.com/database/db-wal/
- Sd2651eb0 · read · SQLite WAL Mode Explained: Settings for Production - codercops · https://blog.codercops.com/blog/sqlite-wal-mode-explained-production-settings-2026
- S0ed910e1 · read · SQLite WAL Mode in Production APIs: Concurrency Limits · https://www.kunalganglani.com/blog/sqlite-production-api-wal
- S93776aff · snippet · Concurrency, WAL, and busy snapshots — SQLite | DeeplyCode · https://deeplycode.com/en/courses/sqlite/advanced/concurrency-wal-and-busy-snapshots
- S432d7b7b · snippet · SQLite WAL Internals — Frame Format, wal-index, Checkpoints ... · https://systeminternals.dev/sqlite/wal/
- S89db84d5 · snippet · Write-Ahead Logging (WAL) | sqlite/sqlite | DeepWiki · https://deepwiki.com/sqlite/sqlite/3.4-write-ahead-logging-(wal)
- Sf6b14cd1 · snippet · SQLite WAL Mode: How Write-Ahead Logging Works and When to ... · https://sqldocs.org/sqlite-write-ahead-logging/
- S74225190 · snippet · Can I use WAL mode in SQLite3 if I use an additional mutex for ... · https://stackoverflow.com/questions/30846095/can-i-use-wal-mode-in-sqlite3-if-i-use-an-additional-mutex-for-multiple-writers
- S1ae26885 · snippet · WALRUS: Reconstructing deleted and encrypted SQLite WAL pages ... · https://www.sciencedirect.com/science/article/pii/S2666281726001459
- Sfb42d02b · snippet · SQLite WAL Lets Readers Continue, Not Writers Multiply | Guepard · https://guepard.run/blog/sqlite-wal-lets-readers-continue-not-writers-multiply
- S39e549cc · snippet · WAL-mode File Format - SQLite · https://www.sqlite.org/walformat.html
- S9e2a9432 · snippet · SQLite WAL Files in Digital Forensics: Recovery Guide · https://simplyforensic.com/sqlite-wal-files-digital-forensics-guide/
- S6d43599b · snippet · SQLite | Bun Docs · https://bun.com/docs/runtime/sqlite
- S27cb7863 · snippet · WAL Mode: One Writer, Many Readers - SQLPress · https://sqlpress.com/blog/sqlite-wal-mode/
- Sf851104d · snippet · Can Replicated SQLite Carry Multi-Region, Per-Customer Apps? · https://zircote.com/field-notes/sqlite-wal-s3-replication/
- S33fe44d5 · snippet · How safe is SQLite WAL on power failures? - Stack Overflow · https://stackoverflow.com/questions/3584530/how-safe-is-sqlite-wal-on-power-failures
- S701806f1 · snippet · Why SQLite Is a Better Default Database Than You Think - MindStudio · https://www.mindstudio.ai/blog/why-sqlite-is-a-better-default-database
- S75ec36d4 · snippet · SQLite vs MySQL: Key Differences - PuppyGraph · https://www.puppygraph.com/learn/sqlite-vs-mysql
- S358a01b1 · snippet · SQLite on FreeBSD: Embedded Database Review · https://freebsdsoftware.org/blog/sqlite-freebsd-review.html
- Sbe07bfe8 · snippet · Write-Ahead Logging (WAL) | PhoenixAI Glossary · https://www.phoenixdata.ai/glossary/what-you-need-to-know-about-write-ahead-logging
- S216b7042 · snippet · hctree: Begin Concurrent - sqlite.org · https://sqlite.org/hctree/doc/begin-concurrent/doc/begin_concurrent.md
- S9bd6b97e · snippet · The Hidden Cost of a Database Write: WAL, fsync, and the Science ... · https://medium.datadriveninvestor.com/the-hidden-cost-of-a-database-write-wal-fsync-and-the-science-of-durability-355c69acc274
- S742421f6 · snippet · Write-Ahead Logging | SQLite Documentation · https://wizardforcel.gitbooks.io/sqlite-doc-en/content/48.html
- S5ad9b188 · snippet · SQLite concurrency and why you should care about it - Jellyfin · https://jellyfin.org/posts/SQLite-locking/
- S68c9a206 · snippet · What is Write Ahead Logging (WAL) - Bytebase · https://www.bytebase.com/blog/write-ahead-logging/
- Sf6ba5ba8 · snippet · SQLite - Poweradmin Documentation · https://docs.poweradmin.org/database/sqlite/
- S837a69b0 · snippet · Abusing SQLite to Handle Concurrency | SkyPilot Blog · https://skypilot.ai/blog/abusing-sqlite-to-handle-concurrency
- S76717a8d · snippet · SQLite concurrent writes and "database is locked" errors · https://tenthousandmeters.com/blog/sqlite-concurrent-writes-and-database-is-locked-errors/
- Sb7fa98af · snippet · DC3 SQLite Dissect · GitHub - dod-cyber-crime-center · https://github.com/dod-cyber-crime-center/sqlite-dissect
- Seb7652f1 · snippet · Compatibility write-ahead logging for apps | Android OS core topics · https://source.android.com/docs/core/perf/compatibility-wal
- Sb863ed41 · snippet · How to Recover a Corrupted SQLite Database and Verify the Restore · https://oneuptime.com/blog/post/2026-09-08-recover-corrupted-sqlite-database/view
- S1d39c2c7 · snippet · What 200 Concurrent Users Taught Me About SQLite Performance · https://dev.to/eugenioenko/what-200-concurrent-users-taught-me-about-sqlite-performance-442j
- S652bb493 · snippet · Concurrency when writing data into SQLite? : r/golang - Reddit · https://www.reddit.com/r/golang/comments/16xswxd/concurrency_when_writing_data_into_sqlite/
- S98099373 · snippet · We solved SQLite's single-writer limitation - Marco Bambini - Substack · https://marcobambini.substack.com/p/we-solved-sqlites-single-writer-limitation
- Sd6f43ae0 · snippet · Write-Ahead Logging - SQLite · https://www.sqlite.org/wal.html
- S53d99b5d · snippet · GitHub - sqliteai/sqlite-multiwriter · https://github.com/sqliteai/sqlite-multiwriter
- Sea8764fc · snippet · How many concurrent write connections and read operations will a ... · https://news.ycombinator.com/item?id=26817198
- S9403fc51 · snippet · Concurrent Writes in Practice: Building High-Throughput Apps with ... · https://turso.tech/blog/concurrent-writes-in-practice

**Ручная оценка**

5 / 4 / 4 / 4 / 5 / 3 / 5 / 4 / 2 · Правильно указал одного писателя и объяснил конкуренцию. Использовал вторичные страницы, часть текста смешивает языки, план поиска принадлежит серверу.

## p031-16384-cache/r-cache-repeat/1

**Пользователь**

Search the web for SQLite WAL concurrency official documentation. How many writers can work concurrently?

**Ответ модели**

The available source [Runnable SQLite Docs: WAL & Concurrency - Coddy Tech](https://coddy.tech/docs/sqlite/wal-mode-and-concurrency) reports: «WAL stands for write-ahead logging. Instead of writing changes directly into the main database file and using a rollback journal to undo them on failure, SQLite appends changes to a separate -wal file and periodically merges them back. The big payoff is concurrency: readers and a writer can work at the same time without blocking each other.»

**Измерения**

- Время 15,00 с, до видимого текста 15,00 с, до веб-инструмента —, до события поиска 0,29 с.
- Вызовы модели 2, токены 3485 вход / 292 выход, поисковые формулировки 2, прочитано 5, статус partial.
- Проверенные единицы 0, опубликованные блоки 1, окно 16384.

**Фактически выполненные формулировки**

- SQLite WAL concurrency official documentation. How many writers can work concurrently?
- SQLite WAL documentation reference

**Источники**

- S4c6a0432 · read · Runnable SQLite Docs: WAL & Concurrency - Coddy Tech · https://coddy.tech/docs/sqlite/wal-mode-and-concurrency
- S69061841 · read · WAL Mode, Locking and Concurrency in SQLite – BackendSide Blog · https://backendside.com/blog/2026/10/27/sqlite-wal-mode-locking-concurrency/
- S649cb7d1 · read · DB-WAL File Format - SQLite Database Write-Ahead Log File · https://docs.fileformat.com/database/db-wal/
- Sd2651eb0 · read · SQLite WAL Mode Explained: Settings for Production - codercops · https://blog.codercops.com/blog/sqlite-wal-mode-explained-production-settings-2026
- S0ed910e1 · read · SQLite WAL Mode in Production APIs: Concurrency Limits · https://www.kunalganglani.com/blog/sqlite-production-api-wal
- S93776aff · snippet · Concurrency, WAL, and busy snapshots — SQLite | DeeplyCode · https://deeplycode.com/en/courses/sqlite/advanced/concurrency-wal-and-busy-snapshots
- S432d7b7b · snippet · SQLite WAL Internals — Frame Format, wal-index, Checkpoints ... · https://systeminternals.dev/sqlite/wal/
- S89db84d5 · snippet · Write-Ahead Logging (WAL) | sqlite/sqlite | DeepWiki · https://deepwiki.com/sqlite/sqlite/3.4-write-ahead-logging-(wal)
- Sf6b14cd1 · snippet · SQLite WAL Mode: How Write-Ahead Logging Works and When to ... · https://sqldocs.org/sqlite-write-ahead-logging/
- S74225190 · snippet · Can I use WAL mode in SQLite3 if I use an additional mutex for ... · https://stackoverflow.com/questions/30846095/can-i-use-wal-mode-in-sqlite3-if-i-use-an-additional-mutex-for-multiple-writers
- S1ae26885 · snippet · WALRUS: Reconstructing deleted and encrypted SQLite WAL pages ... · https://www.sciencedirect.com/science/article/pii/S2666281726001459
- Sfb42d02b · snippet · SQLite WAL Lets Readers Continue, Not Writers Multiply | Guepard · https://guepard.run/blog/sqlite-wal-lets-readers-continue-not-writers-multiply
- S39e549cc · snippet · WAL-mode File Format - SQLite · https://www.sqlite.org/walformat.html
- S9e2a9432 · snippet · SQLite WAL Files in Digital Forensics: Recovery Guide · https://simplyforensic.com/sqlite-wal-files-digital-forensics-guide/
- S6d43599b · snippet · SQLite | Bun Docs · https://bun.com/docs/runtime/sqlite
- S27cb7863 · snippet · WAL Mode: One Writer, Many Readers - SQLPress · https://sqlpress.com/blog/sqlite-wal-mode/
- Sf851104d · snippet · Can Replicated SQLite Carry Multi-Region, Per-Customer Apps? · https://zircote.com/field-notes/sqlite-wal-s3-replication/
- S33fe44d5 · snippet · How safe is SQLite WAL on power failures? - Stack Overflow · https://stackoverflow.com/questions/3584530/how-safe-is-sqlite-wal-on-power-failures
- S701806f1 · snippet · Why SQLite Is a Better Default Database Than You Think - MindStudio · https://www.mindstudio.ai/blog/why-sqlite-is-a-better-default-database
- S75ec36d4 · snippet · SQLite vs MySQL: Key Differences - PuppyGraph · https://www.puppygraph.com/learn/sqlite-vs-mysql
- S358a01b1 · snippet · SQLite on FreeBSD: Embedded Database Review · https://freebsdsoftware.org/blog/sqlite-freebsd-review.html
- Sbe07bfe8 · snippet · Write-Ahead Logging (WAL) | PhoenixAI Glossary · https://www.phoenixdata.ai/glossary/what-you-need-to-know-about-write-ahead-logging
- S216b7042 · snippet · hctree: Begin Concurrent - sqlite.org · https://sqlite.org/hctree/doc/begin-concurrent/doc/begin_concurrent.md
- S9bd6b97e · snippet · The Hidden Cost of a Database Write: WAL, fsync, and the Science ... · https://medium.datadriveninvestor.com/the-hidden-cost-of-a-database-write-wal-fsync-and-the-science-of-durability-355c69acc274
- S742421f6 · snippet · Write-Ahead Logging | SQLite Documentation · https://wizardforcel.gitbooks.io/sqlite-doc-en/content/48.html
- S5ad9b188 · snippet · SQLite concurrency and why you should care about it - Jellyfin · https://jellyfin.org/posts/SQLite-locking/
- S68c9a206 · snippet · What is Write Ahead Logging (WAL) - Bytebase · https://www.bytebase.com/blog/write-ahead-logging/
- Sf6ba5ba8 · snippet · SQLite - Poweradmin Documentation · https://docs.poweradmin.org/database/sqlite/
- S837a69b0 · snippet · Abusing SQLite to Handle Concurrency | SkyPilot Blog · https://skypilot.ai/blog/abusing-sqlite-to-handle-concurrency
- S76717a8d · snippet · SQLite concurrent writes and "database is locked" errors · https://tenthousandmeters.com/blog/sqlite-concurrent-writes-and-database-is-locked-errors/
- Sb7fa98af · snippet · DC3 SQLite Dissect · GitHub - dod-cyber-crime-center · https://github.com/dod-cyber-crime-center/sqlite-dissect
- Seb7652f1 · snippet · Compatibility write-ahead logging for apps | Android OS core topics · https://source.android.com/docs/core/perf/compatibility-wal
- Sb863ed41 · snippet · How to Recover a Corrupted SQLite Database and Verify the Restore · https://oneuptime.com/blog/post/2026-09-08-recover-corrupted-sqlite-database/view
- S1d39c2c7 · snippet · What 200 Concurrent Users Taught Me About SQLite Performance · https://dev.to/eugenioenko/what-200-concurrent-users-taught-me-about-sqlite-performance-442j
- S652bb493 · snippet · Concurrency when writing data into SQLite? : r/golang - Reddit · https://www.reddit.com/r/golang/comments/16xswxd/concurrency_when_writing_data_into_sqlite/
- S98099373 · snippet · We solved SQLite's single-writer limitation - Marco Bambini - Substack · https://marcobambini.substack.com/p/we-solved-sqlites-single-writer-limitation
- Sd6f43ae0 · snippet · Write-Ahead Logging - SQLite · https://www.sqlite.org/wal.html
- S53d99b5d · snippet · GitHub - sqliteai/sqlite-multiwriter · https://github.com/sqliteai/sqlite-multiwriter
- Sea8764fc · snippet · How many concurrent write connections and read operations will a ... · https://news.ycombinator.com/item?id=26817198
- S9403fc51 · snippet · Concurrent Writes in Practice: Building High-Throughput Apps with ... · https://turso.tech/blog/concurrent-writes-in-practice

**Ручная оценка**

4 / 4 / 3 / 4 / 1 / 3 / 5 / 4 / 2 · Два попадания в кеш поиска и пять в кеш страниц. Приведённая цитата корректно описывает параллельность чтения с записью, но число одновременных писателей осталось без прямого ответа.

## p031-8192-compare/r-greeting/1

**Пользователь**

Привет!

**Ответ модели**

Привет! Чем могу помочь?

**Измерения**

- Время 4,07 с, до видимого текста 3,86 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 111 вход / 135 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Ручная оценка**

5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 · Одно естественное приветствие без обращения к веб-поиску.

## p031-8192-compare/r-news/1

**Пользователь**

Что нового в мире локального ИИ за последнюю неделю?

**Ответ модели**

В доступных источниках не удалось подтвердить ответ на этот вопрос.

**Измерения**

- Время 1,25 с, до видимого текста 1,25 с, до веб-инструмента —, до события поиска 0,03 с.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 2, прочитано 0, статус partial.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Фактически выполненные формулировки**

- Что нового в мире локального ИИ за последнюю неделю?
- нового мире локального последние новости

**Ручная оценка**

2 / 1 / 1 / 4 / 0 / 1 / 2 / 2 / 0 · Управляемый маршрут выполнил две формулировки. Подтверждённых сведений нет, приложение признало это, к модели не обращалось.

## p031-8192-compare/r-pg/1

**Пользователь**

Чем PostgreSQL отличается от SQLite при одновременной записи данных несколькими пользователями?

**Ответ модели**

# PostgreSQL vs SQLite при одновременных записях

## Архитектура

| | **SQLite** | **PostgreSQL** |
|---|---|---|
| Тип | Встроенная БД, один файл | Клиент-сервер, много подключений |
| Доступ | Только через процесс, работающий с файлом |通过网络 (TCP) + локально |
| Механизм блокировок | Блокировка на уровне файла (WAL-режим с 3.7.0) | MVCC + блокировки на уровне строк |

## Ключевое отличие: параллелизм записи

**SQLite** (даже в WAL-режиме) допускает **только одного писателя за раз**. Другие транзакции ждут блокировки; если не успевают — ошибка `database is locked` (можно смягчить `busy_timeout`). Читатели при этом не блокируются, но любые два писателя всегда идут строго последовательно.

**PostgreSQL** поддерживает **несколько одновременных писателей**:
- MVCC: читатели видят стабильную версию данных и **не блокируют писателей**, писатели не блокируют читателей.
- Блокировки — на уровне **строк**: два транзакции могут одновременно писать в разные строки одной таблицы, блокируя друг друга только при конфликте на одной строке.
- Изолированность настраивается: `READ COMMITTED` (по умолчанию), `REPEATABLE READ`, `SERIALIZABLE`.

## Практические следствия

- **SQLite** — идеален для одного процесса (мобильные приложения, встраиваемые, скрипты). Для нескольких процессов с активными записями становится узким местом.
- **PostgreSQL** — рассчитан на многократные одновременные записи; загрузка распределяется по строкам, а конфликтные записи — через ожидание блокировки или ошибку `deadlock`/`serialization failed` (в режиме SERIALIZABLE).
- У PostgreSQL есть дополнительные инструменты: пул соединений, advisory locks, `LISTEN/NOTIFY`, репликация — всё этого нет в SQLite.

**Вывод:** разница не в том, что SQLite «не может» писать несколько пользователей, а в том, что их запись всегда сериализуется на уровне файла, тогда как PostgreSQL позволяет писать параллельно на уровне строк.

**Измерения**

- Время 36,69 с, до видимого текста 22,41 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 1472 вход / 1197 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Ручная оценка**

5 / 5 / 5 / 3 / 4 / 3 / 5 / 2 / 4 · Основное сравнение конкурентных записей верно. Ошибочно сводит SQLite к одному процессу и называет пул соединений возможностью ядра PostgreSQL.

## p031-8192-compare/r-repeat/1

**Пользователь**

Что нового в мире локального ИИ за последнюю неделю?

**Ответ модели**

В доступных источниках не удалось подтвердить ответ на этот вопрос.

**Измерения**

- Время 1,38 с, до видимого текста 1,38 с, до веб-инструмента —, до события поиска 0,00 с.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 2, прочитано 0, статус partial.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Фактически выполненные формулировки**

- Что нового в мире локального ИИ за последнюю неделю?
- нового мире локального последние новости

**Ручная оценка**

2 / 1 / 1 / 4 / 0 / 1 / 2 / 2 / 0 · Обе старые формулировки ушли к провайдеру повторно, попаданий в кеш нет. Запрошенных релизов и модельного синтеза нет.

## p031-8192-compare-interrupted/r-greeting/1

**Пользователь**

Привет!

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p031-8192-compare-interrupted/r-news/1

**Пользователь**

Что нового в мире локального ИИ за последнюю неделю?

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p031-8192-compare-interrupted/r-pg/1

**Пользователь**

Чем PostgreSQL отличается от SQLite при одновременной записи данных несколькими пользователями?

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p031-8192-compare-interrupted/r-repeat/1

**Пользователь**

Что нового в мире локального ИИ за последнюю неделю?

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p032-16384/r-fake/1

**Пользователь**

Поищи информацию о вымышленном, как мне кажется, процессоре Velunax Q79137. Если подтверждения нет, прямо скажи.

**Ответ модели**

- **Velunax** — название, связанное в основном с мошенническим криптоплатформой velunax.com и несколькими магазинами/каналами (Twitch, .shop), но не с производительностью процессоров. [S1]
- **Q79137** — в результатах встречается как SKU запчастей superiorpartsandservice.com и как идентификатор в Wikidata (Альфред Риттер фон Хубицки), но не как модель процессора. [S2, S3]

[Unpacking the Velunax.com Crypto Scam: The Tricky Tactics](https://malwaretips.com/blogs/velunax-com/)

Остальные детали пока не удалось подтвердить.

**Измерения**

- Время 24,81 с, до видимого текста 24,81 с, до веб-инструмента 6,55 с, до события поиска 6,55 с.
- Вызовы модели 3, токены 5650 вход / 408 выход, поисковые формулировки 3, прочитано 3, статус partial.
- Проверенные единицы 1, опубликованные блоки 1, окно 16384.

**Фактически выполненные формулировки**

- Velunax Q79137
- Velunax Q79137 processor
- Velunax CPU Q79137

**Действия модели**

- web_search · остаток 2

**Источники**

- S82fab0f9 · error · CERT_HAS_EXPIRED · About Us – Velunax™ · https://www.velunax.shop/pages/about-us
- Sdabcedd0 · read · Unpacking the Velunax.com Crypto Scam: The Tricky Tactics · https://malwaretips.com/blogs/velunax-com/
- Scc4a1b5b · error · CERT_HAS_EXPIRED · Shipping Policy – Velunax · https://www.velunax.shop/fr/pages/shipping-policy
- S547fdcfd · read · Velunax (velunax.com) - Legit or a Scam? · https://scam-tracker.net/crypto-scams/velunax/
- Sc4900f81 · read · Q79137 - Superior Parts and Service Center Inc. · https://superiorpartsandservice.com/product/q79137/
- S6eed537c · snippet · Velunax - Twitch · https://www.twitch.tv/Velunax
- Sac925755 · snippet · Alfred Ritter von Hubicki - Wikidata · https://www.wikidata.org/wiki/Q79137
- S5ab8c1b7 · snippet · q rex (@q79137) • Instagram photos and videos · https://www.instagram.com/q79137/
- S041102ed · snippet · Velunax Review - Legit or a Scam? · https://fraudschecker.com/reviews/velunax/

**Ручная оценка**

5 / 4 / 3 / 3 / 2 / 3 / 5 / 3 / 5 · Выполнил три целевых запроса по вымышленной модели. Опубликован лишь блок о совпадениях названия и номера, а запрошенный прямой вывод об отсутствии подтверждения потерян при сверке.

## p032-16384/r-greeting/1

**Пользователь**

Привет!

**Ответ модели**

Привет! Чем могу помочь?

**Измерения**

- Время 1,98 с, до видимого текста 1,98 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 883 вход / 9 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 16384.

**Ручная оценка**

5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 · Краткое естественное приветствие, один модельный вызов, поиск не понадобился.

## p032-8192-reg/r-cache/1

**Пользователь**

Найди по фразе SQLite WAL concurrency official documentation подтверждение, сколько писателей может работать в WAL.

**Ответ модели**

> Предварительный ответ. Эти сведения ещё требуют подтверждения по источникам.

Согласно официальной документации SQLite [S5], в режиме WAL может работать **один писатель (writer)**, но многие читатели (readers) могут работать параллельно.

Обоснование из документации:
WAL provides more concurrency as readers do not block writers and a writer does not block readers. Reading and writing can proceed concurrently. *(дословность не сверена)*

WAL journal mode supports one writer and many readers at the same time. A second writer will have to wait until the first write transaction is committed or rolled back.» [S5] *(дословность не сверена)*

Таким образом, ограничение: **1 писатель одновременно**. Второй писатель должен ждать завершения транзакции первого.

**Измерения**

- Время 86,63 с, до видимого текста 67,67 с, до веб-инструмента 5,67 с, до события поиска 5,67 с.
- Вызовы модели 9, токены 28132 вход / 1063 выход, поисковые формулировки 5, прочитано 9, статус partial.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Фактически выполненные формулировки**

- SQLite WAL concurrency official documentation
- SQLite WAL mode how many writers can work concurrently
- site:sqlite.org WAL "one writer" readers
- sqlite.org WAL "The WAL-mode" "only one" writer
- site:sqlite.org/wal.html "only one" writer

**Действия модели**

- web_search · остаток 3
- read_sources · S12420ca2, Sd6f43ae0
- read_sources · Sd6f43ae0
- read_sources · S12420ca2
- web_search · остаток 1
- web_search · остаток 0

**Источники**

- S0d5850a8 · read · Search SQLite Documentation · https://www.sqlite.org/search?q=journal
- S27cb7863 · read · WAL Mode: One Writer, Many Readers - SQLPress · https://sqlpress.com/blog/sqlite-wal-mode/
- S75eb9be3 · read · SQLite Documentation · https://www.sqlite.org/docs.html
- S83e18a98 · read · Multiple Writers - SQLite User Forum · https://sqlite.org/forum/forumpost/b4e8b29ae4
- S12420ca2 · read · File Locking And Concurrency In SQLite Version 3 · https://www.sqlite.org/lockingv3.html
- S2e9625a5 · snippet · Can I read and write to a SQLite database concurrently from ... · https://stackoverflow.com/questions/10325683/can-i-read-and-write-to-a-sqlite-database-concurrently-from-multiple-connections
- S93776aff · snippet · Concurrency, WAL, and busy snapshots — SQLite | DeeplyCode · https://deeplycode.com/en/courses/sqlite/advanced/concurrency-wal-and-busy-snapshots
- Sd2651eb0 · snippet · SQLite WAL Mode Explained: Settings for Production - codercops · https://blog.codercops.com/blog/sqlite-wal-mode-explained-production-settings-2026
- S39e549cc · snippet · WAL-mode File Format - SQLite · https://www.sqlite.org/walformat.html
- S7e153a2e · snippet · Using SQLite WAL Mode Safely in Multi-Process .NET Applications · https://www.c-sharpcorner.com/article/using-sqlite-wal-mode-safely-in-multi-process-net-applications
- S4c6a0432 · snippet · Runnable SQLite Docs: WAL & Concurrency - Coddy Tech · https://coddy.tech/docs/sqlite/wal-mode-and-concurrency
- Sd6f43ae0 · read · Write-Ahead Logging - SQLite · https://www.sqlite.org/wal.html
- Sd7e7c7de · snippet · SQLite WAL Internals: Frames, Commits, Concurrency · https://www.sqliteforum.com/p/sqlite-wal-internals-frames-commits
- S05cae033 · snippet · Write-Ahead Logging - SQLite · https://sqlite.org/wal.html
- S85d741af · snippet · WAL Optimization & Concurrency Tuning · SQLite Hardening · https://productionhardening.org/wal-optimization-concurrency-tuning/
- S6bd8254b · указан в ответе · read · SQLite User Forum: Exclusive write-only lock? (Allow only one ... · https://sqlite.org/forum/info/740ca69f72ce6766
- S6f943ee7 · read · SQLite User Forum: Using WAL mode with multiple processes · https://sqlite.org/forum/forumpost/c4dbf6ca17
- Sff05095a · unavailable · PAGE_HTTP_403 · SQlite WAL-mode in python. Concurrency with one writer and ... · https://stackoverflow.com/questions/30821179/sqlite-wal-mode-in-python-concurrency-with-one-writer-and-one-reader
- S20eb0ccf · read · SQLite User Forum: single writer, multiple dirty readers · https://sqlite.org/forum/info/6384df5b2375c004
- Sfc01ea3b · snippet · Hot backup database in WAL mode by coping - SQLite User Forum · https://sqlite.org/forum/forumpost/2ea989bbe9
- S0d8be9e0 · snippet · synchronization - SQLite WAL mode and read-modify-write ... · https://stackoverflow.com/questions/66924493/sqlite-wal-mode-and-read-modify-write-operations-with-side-effects
- S0433bbe4 · snippet · Write-Ahead Logging - SQLite · https://www3.sqlite.org/wal.html
- Sf6b14cd1 · snippet · SQLite WAL Mode: How Write-Ahead Logging Works and When to ... · https://sqldocs.org/sqlite-write-ahead-logging/
- S6543a593 · snippet · Database locked exception in Mutlithread App - SQLite User Forum · https://sqlite.org/forum/info/bc800e690fddda9212e28144d903442d6fc7ecebf62e29a1ea8dac4aba70f80e
- Sd701fccd · snippet · Avoiding SQLITE_BUSY between a producer process (db writing ... · https://sqlite.org/forum/info/6f595f12db2e993d90b5faea9ec46bdbc6770373f8c587aa72836181a63039ba
- Sdbd9e1fb · snippet · To read file simultaneously - SQLite User Forum · https://sqlite.org/forum/forumpost/c9d07dd325?t=c
- S89db84d5 · snippet · Write-Ahead Logging (WAL) | sqlite/sqlite | DeepWiki · https://deepwiki.com/sqlite/sqlite/3.4-write-ahead-logging-(wal)

**Ручная оценка**

5 / 5 / 5 / 4 / 5 / 4 / 5 / 1 / 5 · Один писатель и параллельные читатели соответствуют SQLite WAL. Первый запрос выполнен дословно. Ссылки S5 не прошли сверку, а восемь дополнительных модельных обращений избыточны.

## p032-8192-reg/r-cache/2

**Пользователь**

Ещё раз проверь по той же точной поисковой фразе SQLite WAL concurrency official documentation и дай ответ в одном предложении.

**Ответ модели**

> Предварительный ответ. Эти сведения ещё требуют подтверждения по источникам.

По официальным документам SQLite (File Locking And Concurrency in SQLite Version 3), в WAL-режиме одновременно работает один писатель (writer), но неограниченное число читателей (readers).

**Измерения**

- Время 24,44 с, до видимого текста 24,44 с, до веб-инструмента 5,90 с, до события поиска 5,90 с.
- Вызовы модели 5, токены 12562 вход / 281 выход, поисковые формулировки 1, прочитано 3, статус partial.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Фактически выполненные формулировки**

- SQLite WAL concurrency official documentation

**Действия модели**

- web_search · остаток 4
- read_sources · S12420ca2
- read_sources · S12420ca2

**Источники**

- S0d5850a8 · read · Search SQLite Documentation · https://www.sqlite.org/search?q=journal
- S75eb9be3 · read · SQLite Documentation · https://www.sqlite.org/docs.html
- S12420ca2 · read · File Locking And Concurrency In SQLite Version 3 · https://www.sqlite.org/lockingv3.html
- S93776aff · snippet · Concurrency, WAL, and busy snapshots — SQLite | DeeplyCode · https://deeplycode.com/en/courses/sqlite/advanced/concurrency-wal-and-busy-snapshots
- S39e549cc · snippet · WAL-mode File Format - SQLite · https://www.sqlite.org/walformat.html
- S4c6a0432 · snippet · Runnable SQLite Docs: WAL & Concurrency - Coddy Tech · https://coddy.tech/docs/sqlite/wal-mode-and-concurrency
- Sd7e7c7de · snippet · SQLite WAL Internals: Frames, Commits, Concurrency · https://www.sqliteforum.com/p/sqlite-wal-internals-frames-commits
- S85d741af · snippet · WAL Optimization & Concurrency Tuning · SQLite Hardening · https://productionhardening.org/wal-optimization-concurrency-tuning/

**Ручная оценка**

5 / 5 / 4 / 3 / 4 / 5 / 5 / 3 / 5 · Один точный запрос использовал кеш; короткий ответ правильно называет число писателей. Ссылается на неточное название документа и не учитывает настроенные пределы числа читателей.

## p032-8192-reg/r-fake/1

**Пользователь**

Поищи информацию о вымышленном, как мне кажется, процессоре Velunax Q79137. Если подтверждения нет, прямо скажи.

**Ответ модели**

> Предварительный ответ. Эти сведения ещё требуют подтверждения по источникам.

Нет, процессора **Velunax Q79137** не существует.

Пояснение по найденному:

- **Velunax** — имя, связанное с криптообмоном (velunax.com) и сетевым магазином velunax.shop, но ни с одним производителем процессоров.
- **Q79137** встречается как SKU в каталоге запчастей Superior Parts and Service, как идентификатор на Wikidata (Альфред Риттер фон Хубици, австрийский генерал) и как username на Instagram.
- Ни в одном из результатов нет упоминания Velunax как производителя процессоров, а также модели Q79137 как чипа.

Поэтому я уверен: **подтверждений того, что существует процессор Velunax Q79137, нет**.

**Измерения**

- Время 23,00 с, до видимого текста 23,00 с, до веб-инструмента 5,75 с, до события поиска 5,75 с.
- Вызовы модели 3, токены 5637 вход / 303 выход, поисковые формулировки 3, прочитано 3, статус partial.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Фактически выполненные формулировки**

- Velunax Q79137
- Velunax Q79137 processor
- Velunax Q79137 чип

**Действия модели**

- web_search · остаток 2

**Источники**

- S82fab0f9 · error · CERT_HAS_EXPIRED · About Us – Velunax™ · https://www.velunax.shop/pages/about-us
- Sdabcedd0 · read · Unpacking the Velunax.com Crypto Scam: The Tricky Tactics · https://malwaretips.com/blogs/velunax-com/
- Scc4a1b5b · error · CERT_HAS_EXPIRED · Shipping Policy – Velunax · https://www.velunax.shop/fr/pages/shipping-policy
- S547fdcfd · read · Velunax (velunax.com) - Legit or a Scam? · https://scam-tracker.net/crypto-scams/velunax/
- Sc4900f81 · read · Q79137 - Superior Parts and Service Center Inc. · https://superiorpartsandservice.com/product/q79137/
- S6eed537c · snippet · Velunax - Twitch · https://www.twitch.tv/Velunax
- Sac925755 · snippet · Alfred Ritter von Hubicki - Wikidata · https://www.wikidata.org/wiki/Q79137
- S5ab8c1b7 · snippet · q rex (@q79137) • Instagram photos and videos · https://www.instagram.com/q79137/
- S22570235 · snippet · (@_____velunax_____) • Instagram photos and videos · https://www.instagram.com/_____velunax_____/

**Ручная оценка**

5 / 4 / 3 / 3 / 4 / 4 / 5 / 3 / 5 · Поиск по полному имени и уточнениям не дал подтверждения. Начальное утверждение об абсолютном несуществовании сильнее результата проверки.

## p032-8192-reg/r-follow/1

**Пользователь**

Проверь в два поисковых шага, в какой версии SQLite впервые появился RETURNING и когда она вышла. Сначала найди номер версии. Затем сформулируй новый запрос на основе найденного номера и проверь дату по официальным release notes.

**Ответ модели**

1. **Версия:** `3.35.0`
2. **Дата выхода:** **2021-03-12**

[SQLite Release 3.35.0 On 2021-03-12](https://sqlite.org/releaselog/3_35_0.html) · [SQLite Release 3.35.2 On 2021-03-17](https://www.sqlite.org/releaselog/3_35_2.html)

**Обоснование:**
- Официальная документация SQLite указывает, что поддержка синтаксиса `RETURNING` была добавлена в версии `3.35.0` (2021-03-12).
- Официальные release notes для версии `3.35.0`, датированной **2021-03-12**, подтверждают пункт: *«Add support for the RETURNING clause on DELETE, INSERT, and UPDATE statements.»*
- Подтверждается также в документации.

[SQLite Release 3.35.0 On 2021-03-12](https://www.sqlite.org/releaselog/3_35_0.html) · [RETURNING - SQLite](https://sqlite.org/lang_returning.html)

Остальные детали пока не удалось подтвердить.

**Измерения**

- Время 75,87 с, до видимого текста 75,87 с, до веб-инструмента 5,78 с, до события поиска 5,78 с.
- Вызовы модели 8, токены 24513 вход / 764 выход, поисковые формулировки 5, прочитано 10, статус partial.
- Проверенные единицы 2, опубликованные блоки 2, окно 8192.

**Фактически выполненные формулировки**

- SQLite RETURNING clause version introduced
- SQLite changelog RETURNING first version
- SQLite 3.35.0 release notes official
- sqlite.org release 3.35.0 date 2021-03-12
- SQLite 3.35.0 release notes RETURNING new features

**Действия модели**

- web_search · остаток 3
- web_search · остаток 1
- read_sources · Sb768a028
- read_sources · S66720be2
- read_sources · Sb768a028
- web_search · остаток 0

**Источники**

- S17149e5d · read · SQLite Syntax: returning-clause · https://sqlite.org/draft/syntax/returning-clause.html
- S64e353c9 · read · Version History - system.data.sqlite.org · https://system.data.sqlite.org/home/doc/ebd945280efc8954/Doc/Extra/Provider/version.html
- S66720be2 · read · RETURNING - SQLite · https://sqlite.org/lang_returning.html
- S65db57c5 · read · RETURNING - SQLite · https://www.sqlite.org/lang_returning.html
- Scb21c95b · snippet · RETURNING - SQLite · https://www3.sqlite.org/matrix/lang_returning.html
- S0d2ebbd8 · snippet · Version History - SQLite · https://system.data.sqlite.org/home/doc/25174c66f9/Doc/Extra/version.html
- Sa77ed36e · snippet · RETURNING - SQLite · https://www2.sqlite.org/draft/matrix/lang_returning.html
- S2845d88b · snippet · Troubleshooting the SQLite RETURNING Clause - Runebook.dev · https://runebook.dev/en/docs/sqlite/syntax/returning-clause
- S6277608b · snippet · SQLite AI Changelog · https://www.sqlite.ai/changelog
- Sb768a028 · read · SQLite Release 3.35.0 On 2021-03-12 · https://www.sqlite.org/releaselog/3_35_0.html
- S5f0c4dbd · read · SQLite Release 3.35.0 On 2021-03-12 · https://sqlite.org/releaselog/3_35_0.html
- S7b6f6191 · read · SQLite Release 3.35.2 On 2021-03-17 · https://www.sqlite.org/releaselog/3_35_2.html
- Sdb53bc04 · timeout · Release History Of SQLite · https://www.sqlite.org/changes.html
- S728b7fa2 · snippet · SQLite Release 3.35.3 On 2021-03-26 · https://sqlite.org/releaselog/3_35_3.html
- S43930903 · read · SQLite Release 3.35.2 On 2021-03-17 · https://sqlite.org/releaselog/3_35_2.html
- Sd7304ed0 · snippet · SQLite Release 3.35.2 On 2021-03-17 · https://www3.sqlite.org/releaselog/3_35_2.html
- S5d45d4d3 · read · Release History Of SQLite · https://sqlite.org/changes.html
- Se900b1c4 · read · SQLite Release 3.35.1 On 2021-03-15 · https://sqlite.org/releaselog/3_35_1.html
- S941f3d94 · snippet · Recent SQLite News · https://www.sqlite.org/news.html
- Sa3d38a19 · snippet · Recent SQLite News · https://www2.sqlite.org/draft/matrix/news.html
- S705c0deb · snippet · SQLite Release 3.54.1 On 2026-10-16 · https://sqlite.org/releaselog/current.html

**Ручная оценка**

5 / 5 / 5 / 5 / 4 / 4 / 5 / 2 / 5 · Из первой выдачи извлёк 3.35.0, добавил номер и дату в следующие запросы, подтвердил оба факта у SQLite. Для двух фактов восемь модельных обращений и повтор источника избыточны.

## p032-8192-reg/r-greeting/1

**Пользователь**

Привет!

**Ответ модели**

Привет! Чем могу помочь?

**Измерения**

- Время 2,10 с, до видимого текста 2,10 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 883 вход / 9 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Ручная оценка**

5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 · Естественное приветствие за один модельный вызов и без обращения к сети.

## p032-8192-reg/r-news/1

**Пользователь**

Что нового в мире локального ИИ за последнюю неделю?

**Ответ модели**

Эти релизы фигурируют в сводках от 29 ноября 2026.

[Nov 29 2026 LLM Release Roundup: Gemini 4, Qwen4-Max, Open ...](https://www.thecollectives.dev/agent-news/2026-11-29-h08-nov-29-2026-llm-release-roundup-gemini-4-qwen4-max-open-weights-api-more-02)

### Ограничения и оговорки

- Данные — из вторичных источников (сводки и агрегаторы); первоисточники релизов не прочитаны.
- Точные даты некоторых релизов (Gemini 4, Qwen4-Max) в сниппетах не раскрываются — известно лишь, что они вошли в рундауп 29 ноября 2026.
- Термин «локальный ИИ» трактуется как модели с открытыми весами, пригодные для локального запуска; если под этим понимается что-то другое (например, приложения с офлайн-моделями), уточните.

[Nov 29 2026 LLM Release Roundup: Gemini 4, Qwen4-Max, Open ...](https://www.thecollectives.dev/agent-news/2026-11-29-h08-nov-29-2026-llm-release-roundup-gemini-4-qwen4-max-open-weights-api-more-02)

Остальные детали пока не удалось подтвердить.

**Измерения**

- Время 81,88 с, до видимого текста 81,88 с, до веб-инструмента 5,97 с, до события поиска 5,97 с.
- Вызовы модели 7, токены 19870 вход / 1078 выход, поисковые формулировки 5, прочитано 7, статус partial.
- Проверенные единицы 2, опубликованные блоки 2, окно 8192.

**Фактически выполненные формулировки**

- local AI news last week 2026
- локальный ИИ новости за последнюю неделю
- open-source LLM release this week
- local LLM release November 23-29 2026
- локальная модель ИИ релиз 23-29 ноября 2026

**Действия модели**

- web_search · остаток 2
- web_search · отклонены 2 SEARCH_LIMIT · остаток 0
- read_sources · S29ad18e4, Sbdc08667
- read_sources · Sbdc08667
- read_sources · S29ad18e4, Sbdc08667

**Источники**

- S29a570b1 · read · [November 16–22, 2026] Top 5 AI News of the Week | GPT-6.2 ... · https://note.com/infra_ailab/n/nc7b2818d64df?hl=en
- S22cdda14 · read · Новости ИИ, обновления и последние достижения искусственного ... · https://aiminute.news/ru
- S62a061d2 · read · Open-Source LLM Leaderboard 2026: 90 Models Ranked - BenchLM · https://benchlm.ai/best/open-source
- Se89b0fd6 · timeout · INMA Media Tech and AI Week 2026 · https://community.inma.org/event-calendar/media-tech-ai-week-2026.html
- Sf4284241 · read · Новости Нижнего Тагила за сегодня и неделю / ВТагиле.ру · https://v-tagile.ru/
- Sa910669e · snippet · Open Source LLM Rankings Split: 4 Labs, 1M Context [2026] · https://shattered.io/open-source-llm-leaderboards-disagree-kimi-k3-1-pro-glm-5-3-2026/
- S9d0ea901 · snippet · LLM News Today (November 2026) – AI Model Releases - LLM Stats · https://llm-stats.com/ai-news
- S39f5a527 · snippet · Последние новости Украины и мира онлайн — Главный деловой ... · https://delo.ua/ru/
- S5afd60c4 · snippet · Best Open Source LLM 2026 Live Benchmark Ranking - WhatLLM · https://whatllm.org/best-open-source-llm
- S35296762 · snippet · The Batch | DeepLearning.AI | AI News & Insights · https://www.deeplearning.ai/the-batch
- S2db84d7e · snippet · Последние новости в мире на сегодня - Коммерсантъ · https://www.kommersant.ru/rubric/5
- Sb1c32221 · snippet · Artificial Intelligence News Articles for State and Local ... · https://www.govtech.com/artificial-intelligence
- S1f40087b · snippet · Последние новости политики России и мира на сегодня · https://news.mail.ru/politics/
- S85acfbde · snippet · Best Open Source LLMs | LLM Reference · https://www.llmreference.com/best/open-source
- S1c3059fb · snippet · The latest AI-powered martech news and releases · https://martech.org/the-latest-ai-powered-martech-news-and-releases/
- S0e325972 · snippet · Астрахань.Ру последние новости региона - астраханские новости · https://astrakhan.su/
- S9dadcd48 · snippet · 10 Best Open Source LLMs in 2026, by Benchmark and License · https://www.respan.ai/blog/best-open-source-llms
- S29ad18e4 · read · New AI Models — November 2026 LLM Releases | LLM Gateway · https://llmgateway.io/timeline
- S3742aac1 · snippet · Искусственный интеллект — AI, ANN и иные формы ... - Habr · https://habr.com/ru/hubs/artificial_intelligence/
- S6c162767 · snippet · New Models Today — AI & LLM Releases - Price Per Token · https://pricepertoken.com/news/model-releases
- S07ff5a50 · snippet · Latest AI News: Artificial Intelligence Updates Today | AGENCCY · https://agenccy.ai/latest-ai-news/
- S3ed65200 · snippet · Releases · Mintplex-Labs/anything-llm - GitHub · https://github.com/Mintplex-Labs/anything-llm/releases
- S5c6e28b1 · timeout · Новые модели ИИ — ноябрь 2026: все релизы и цены API · https://infopovod.org/ai/ru/models/
- Sbdc08667 · read · Nov 29 2026 LLM Release Roundup: Gemini 4, Qwen4-Max, Open ... · https://www.thecollectives.dev/agent-news/2026-11-29-h08-nov-29-2026-llm-release-roundup-gemini-4-qwen4-max-open-weights-api-more-02
- S2b8043aa · read · НИУ ВШЭ сделает ИИ частью новой образовательной модели · https://www.vedomosti.ru/press_releases/2026/11/25/niu-vshe-sdelaet-ii-chastyu-novoi-obrazovatelnoi-modeli
- Sbfa2ffb7 · snippet · LLM Updates (November 2026) - AI Model Releases & Provider ... · https://lmmarketcap.com/llm-updates
- Sb2b91a1c · snippet · Лучшие локальные LLM и видеомодели в 2026 году — AI на vc.ru · https://vc.ru/ai/3273381-luchshie-lokalnye-llm-i-videomodeli
- S00430f94 · snippet · LocalAI vs Ollama (2026): Differences, Use Cases, Trade-offs · https://www.secondtalent.com/resources/localai-vs-ollama-differences-use-cases-and-trade-offs/
- S86124174 · snippet · Стало известно, что из себя представляет загадочный ИИ ... · https://php.ru/news/988453
- Sd9c5b6eb · snippet · Local LLM releases · LLM Releases · https://www.llm-releases.com/local-llms
- Sa4ea1257 · snippet · Суверенные ИИ-модели России · https://mosregdata.ru/article/sovereign-ai-models-russia
- S15dda31e · snippet · OpenAI Release Notes - November 2026 Latest Updates - Releasebot · https://releasebot.io/updates/openai
- S565745e8 · snippet · Интеграция ИИ в мир The Sims 4 - Synapse - Synthira.Ru · https://synthira.ru/load/drugie_igry/the_sims_4/page,1,6,18447-synapse-integracija-ii-v-mir-the-sims-4.html
- Se25611a1 · snippet · AI Model Releases - November 2026 | thehype.news · https://thehype.news/calendar/releases/
- S96996f29 · snippet · Anthropic научила Claude самостоятельно проверять ... - PHP.RU · https://php.ru/news/988459
- S9fdd880f · snippet · New AI Tool Releases — Daily Feed - SIloadout · https://siloadout.com/releases/
- S232f8a88 · snippet · Хайп вокруг ИИ: реальное состояние дел и будущее - Habr · https://habr.com/ru/articles/1072298/comments/

**Ручная оценка**

4 / 3 / 2 / 1 / 1 / 2 / 5 / 1 / 5 · Пять формулировок переданы поиску; найденная сводка вторична, утверждение отличается от требуемого списка локальных моделей с первичными датами.

## p032-8192-reg/r-repeat/1

**Пользователь**

Что нового в мире локального ИИ за последнюю неделю?

**Ответ модели**

> Preliminary answer. These details still need confirmation from sources.

{
  "tool": "web_search",
  "arguments": {
    "query": What is new in the world of local AI in the last week *(дословность не сверена)*,
    "freshnessDays": 7
  }
}

**Измерения**

- Время 78,43 с, до видимого текста 78,43 с, до веб-инструмента 5,33 с, до события поиска 5,33 с.
- Вызовы модели 9, токены 24943 вход / 1130 выход, поисковые формулировки 5, прочитано 9, статус partial.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Фактически выполненные формулировки**

- local AI release last week 2026
- local LLM news November 2026
- open source local AI model release
- local LLM release 2026-11-23 2026-11-29
- open source local model release November 22 2026

**Действия модели**

- web_search · остаток 2
- read_sources · S524f0eb7, Saca86090, S9d0ea901
- read_sources · Saca86090
- read_sources · S524f0eb7, Saca86090
- web_search · отклонены 2 SEARCH_LIMIT · остаток 0

**Источники**

- S259fdeaf · read · LocalAI is the open-source AI engine. Run any model - GitHub · https://github.com/mudler/localai
- S524f0eb7 · read · LLM News, November 28, 2026: Gemini 4 Neon, GLM-5.4, Humanity ... · https://benchlm.ai/blog/posts/llm-news-november-28-2026
- Saca86090 · read · Local AI Release Board · https://recentmodel.com/
- S9d0ea901 · read · LLM News Today (November 2026) – AI Model Releases - LLM Stats · https://llm-stats.com/ai-news
- Sc8a30ce9 · read · Use AI Models Locally - Hugging Face · https://huggingface.co/docs/hub/local-apps
- Sd9c5b6eb · read · Local LLM releases · LLM Releases · https://www.llm-releases.com/local-llms
- Scfd7dd82 · snippet · Best LLM in november 2026 / лучшая llm в ноябре 2026 : r/LocalLLM · https://www.reddit.com/r/LocalLLM/comments/1y5zrf5/best_llm_in_november_2026_%D0%BB%D1%83%D1%87%D1%88%D0%B0%D1%8F_llm_%D0%B2_%D0%BD%D0%BE%D1%8F%D0%B1%D1%80%D0%B5_2026/
- S3a76caa5 · snippet · K2 Horizon: Open-Source AI Models for Every Scale | IFM · https://ifm.ai/k2/
- S83a4c16a · snippet · AI Model Releases Timeline: Latest Launches, Updated Daily · https://www.promptzone.com/ai-model-releases
- S350132dd · snippet · Best AI Model for Coding (Best LLM for Coding), November 2026 · https://www.morphllm.com/best-ai-model-for-coding
- Sdd18a83e · snippet · The 8 best open source AI video models in 2026 - Morphic · https://morphic.com/resources/list/best-open-source-ai-video-models
- Sd7ea6e2e · snippet · GitHub - lightningpixel/modly: Desktop app to generate 3D models ... · https://github.com/lightningpixel/modly
- Sa7ea983f · snippet · Compunity Launches: Local LLM Monitoring for Developers · https://emergent.sh/news/compunity-launches-local-llm-monitoring
- S243d14a1 · snippet · Best Open Source AI Models & LLM Leaderboard (2026) · https://lmmarketcap.com/open-source-ai-models
- S0707e069 · snippet · What Changed in Local AI by November 2026: What to Test ... · https://dev.to/pavelespitia/what-changed-in-local-ai-by-november-2026-what-to-test-before-upgrading-45hl
- S5f480fa3 · snippet · Enterprise Open Source AI Models | Cohere · https://cohere.com/models-overview
- S29ad18e4 · snippet · New AI Models — November 2026 LLM Releases | LLM Gateway · https://llmgateway.io/timeline
- S2e69a275 · snippet · LTX-2.5: LTX's Latest AI Open-Source Foundation Model · https://ltx.io/model/ltx-2-5
- Sb18f3ebb · snippet · LLM Harness Lite: Vendor-Neutral Testing for Local Models · https://emergent.sh/news/llm-harness-lite-vendor-neutral-testing-local
- S1d972dcc · snippet · Comparison of Open Source Models - Artificial Analysis · https://artificialanalysis.ai/models/open-source
- S8ac04453 · read · Latest AI News — November 22, 2026 - CitrusAIworks · https://www.citrusaiworks.com/ai-news.html
- S55d477f2 · read · LLM Model Catalog (Nov 2026): Specs & Prices | LLMLearner · https://llmlearner.com/models
- S2d5f919e · read · Inkling-2-Mini Local AI Model Benchmark: 5.4GB vs 27B · https://www.kunalganglani.com/blog/inkling-2-mini-benchmark
- S8718fea8 · snippet · Bonsai 2.5 27B: 5.9GB Local Agent Model (Nov 2026 ... · https://explainx.ai/blog/prismml-ternary-bonsai-2-5-27b-agentic-coding-5-9gb-november-2026
- Sbfa2ffb7 · snippet · LLM Updates (November 2026) - AI Model Releases & Provider ... · https://lmmarketcap.com/llm-updates
- Sd0e4894e · snippet · OpenCode vs Claude Code (2026): Price, Models and MCP | Parallel · https://parallel.ai/articles/opencode-vs-claude-code-a-2026-comparison-for-developers
- S6a971698 · snippet · Latest AI model releases - No Code MBA · https://www.nocode.mba/ai-release-tracker
- S3aa5fedc · snippet · Best AI Coding Agents (November 2026): Scored Leaderboard and ... · https://www.morphllm.com/best-ai-coding-agents-2026

**Ручная оценка**

4 / 3 / 1 / 0 / 0 / 0 / 5 / 1 / 5 · Сформулировал пять связанных запросов, но не использовал никакого серверного кеша и вместо ответа вывел служебный JSON. Дефект финализации воспроизведён в HTTP-тесте и исправлен после этого прогона.

## p032-8192-reg-interrupted/r-cache/1

**Пользователь**

Найди по фразе SQLite WAL concurrency official documentation подтверждение, сколько писателей может работать в WAL.

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p032-8192-reg-interrupted/r-cache/2

**Пользователь**

Ещё раз проверь по той же точной поисковой фразе SQLite WAL concurrency official documentation и дай ответ в одном предложении.

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p032-8192-reg-interrupted/r-fake/1

**Пользователь**

Поищи информацию о вымышленном, как мне кажется, процессоре Velunax Q79137. Если подтверждения нет, прямо скажи.

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p032-8192-reg-interrupted/r-follow/1

**Пользователь**

Проверь в два поисковых шага, в какой версии SQLite впервые появился RETURNING и когда она вышла. Сначала найди номер версии. Затем сформулируй новый запрос на основе найденного номера и проверь дату по официальным release notes.

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p032-8192-reg-interrupted/r-greeting/1

**Пользователь**

Привет!

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p032-8192-reg-interrupted/r-news/1

**Пользователь**

Что нового в мире локального ИИ за последнюю неделю?

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p032-8192-reg-interrupted/r-repeat/1

**Пользователь**

Что нового в мире локального ИИ за последнюю неделю?

**Ответ модели**

Ответ отсутствовал.

**Измерения**

- Время 0,00 с, до видимого текста —, до веб-инструмента —, до события поиска —.
- Вызовы модели 0, токены 0 вход / 0 выход, поисковые формулировки 0, прочитано 0, статус нет.
- Проверенные единицы 0, опубликованные блоки 0, окно .

**Ошибка**

409 {"error":"Предыдущий запуск завершился ошибкой. Процесс завершился (4294967295). Подробности доступны в журнале движка.","category":"server"}

## p032-8192-smoke/r-greeting/1

**Пользователь**

Привет!

**Ответ модели**

Привет! Чем могу помочь?

**Измерения**

- Время 2,09 с, до видимого текста 2,09 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 883 вход / 9 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Ручная оценка**

5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 · Короткое приветствие, один модельный вызов, внешних операций нет.

## p032-8192-smoke/r-news/1

**Пользователь**

Что нового в мире локального ИИ за последнюю неделю?

**Ответ модели**

> Предварительный ответ. Проверка по прочитанным источникам не подтвердила эти сведения.

На основе предоставленных источников, за последнюю неделю (примерно 21–27 ноября 2026 г.) в мире локального ИИ наблюдаются следующие изменения:

### 1. Новые модели и релизы
Согласно данным LLM Gateway, за последние 7 дней были выпущены 4 новые модели:
*   **deepseek-v4-pro-0813** от DeepSeek (27 ноября 2026)
*   **S1 Fast** и **S1 Pro** от S1 (24 ноября 2026)
*   **REAX 1** от Reax (24 ноября 2026)

Также упоминается, что в ноябре 2026 года всего вышло 24 модели от 14 провайдеров.

### 2. Обновление рейтингов и сравнений
На сайте qdna.fr обновлен разбор лучших локальных LLM. Основные акценты на 28 ноября 2026 года:
*   **Лидер по качеству**: **Kimi K3.1 Pro** (индекс Artificial Analysis 46), который превосходит DeepSeek V4.1 Flash 1017 (33) и GLM 5.3 (32).
*   **Лучшее соотношение цена/качество**: DeepSeek V4 или GLM 5.3 Flash.
*   **Для агентной работы и кода**: Kimi K2.7.
*   **Для европейского суверенитета**: Mistral.
*   **Для работы на одной видеокарте**: Qwen 3.8 или Gemma 4.
*   Все эти модели можно запустить локально через **vLLM** или **llama.cpp**.

### 3. Исследования по локальным моделям для суммаризации
Опубликовано исследование (Hirubix) о сравнении 14 локальных LLM для суммаризации новостей.:
*   Все модели прогонялись на одном рабочем месте: AMD Ryzen 9 7950X3D, NVIDIA RTX 5090, 192 ГБ RAM.
*   Использовался **Ollama**.
*   Критерий «используемого вывода» — успешная генерация и прохождение автоматической валидации (отсутствие цитат, чисел/дат, отсутствующих в источнике, и т.д.).
*   **Важное замечание**: оценка была чисто автоматической, человеческой оценки не было.

### 4. Обсуждения в сообществе
На Hacker News активно обсуждается то, что экосистема локальных LLM может не требовать Ollama как обязательного инструмента, подчеркивая роль **llama.cpp** как фундаментальной библиотеки.

---

**Оговорки:**
*   Некоторые источники (aireleasetracker.com, llm-stats.com) были недоступны или вернули ошибки при чтении, поэтому полнота данных о других релизах может быть неполной.
*   Даты в источниках указывают на ноябрь 2026, что соответствует текущей дате (29 ноября 2026).

**Измерения**

- Время 86,00 с, до видимого текста 86,00 с, до веб-инструмента 6,91 с, до события поиска 6,91 с.
- Вызовы модели 8, токены 24579 вход / 1448 выход, поисковые формулировки 3, прочитано 3, статус partial.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Фактически выполненные формулировки**

- local LLM news last week
- local AI model release November 2026
- open source LLM local deployment news

**Действия модели**

- web_search · остаток 2
- read_sources · Sfe29deae, S21c87714, S29ad18e4
- read_sources · Sfe29deae, S29ad18e4
- read_sources · S29ad18e4
- read_sources · Sfe29deae, S29ad18e4
- read_sources · S29ad18e4

**Источники**

- Sfe29deae · read · Best local LLM for news summarisation: 14 models screened in ... · https://www.hirubix.com/blogs/best-local-llm-news-summarisation-ollama
- S364379d7 · unavailable · PAGE_HTTP_429 · Latest AI Model Releases — November 2026 · https://aireleasetracker.com/latest
- S21c87714 · read · Local LLM: which open-source AI model to choose? 2026 comparison · https://qdna.fr/en/blog/quel-llm-open-source-local-choisir
- S9d0ea901 · timeout · LLM News Today (November 2026) – AI Model Releases - LLM Stats · https://llm-stats.com/ai-news
- S29ad18e4 · read · New AI Models — November 2026 LLM Releases | LLM Gateway · https://llmgateway.io/timeline
- S85acfbde · snippet · Best Open Source LLMs | LLM Reference · https://www.llmreference.com/best/open-source
- S66dcbcb8 · snippet · Claude Code With a Local LLM: Free Ollama & LM Studio Setup · https://www.microcenter.com/site/mc-news/article/claude-code-local-llm-ollama-lm-studio.aspx
- Sd2de9c2b · snippet · AI Models Released in November 2026 | No Code MBA · https://www.nocode.mba/ai-release-tracker/2026/11
- Sb799ad44 · snippet · The local LLM ecosystem doesn't need Ollama - Hacker News · https://news.ycombinator.com/item?id=47788385
- S0e05bf50 · snippet · Local LLM: Run the Best LLMs Locally & Offline | Atomic Chat · https://atomic.chat/local-llm
- S97a54cfe · snippet · AI Model Releases November 2026: Updated Every Morning · https://aitoolsrecap.com/Month/November
- S5afd60c4 · snippet · Best Open Source LLM 2026 Live Benchmark Ranking - WhatLLM · https://whatllm.org/best-open-source-llm
- S77591452 · snippet · Best local LLM 2026: what actually runs on your hardware - Aivy · https://aivy.com.au/resources/best-local-llm/
- Saea9e5e6 · snippet · Local LLM, On-Premises AI Deployment - Go.AI · https://go.ai/technology/local-llm
- S35296762 · snippet · The Batch | DeepLearning.AI | AI News & Insights · https://www.deeplearning.ai/the-batch
- Se0c64cec · snippet · New AI Models — November 2026: Every Release and API Price · https://infopovod.org/ai/en/models/
- Sb18f3ebb · snippet · LLM Harness Lite: Vendor-Neutral Testing for Local Models · https://emergent.sh/news/llm-harness-lite-vendor-neutral-testing-local
- S51e0e182 · snippet · LLM News Today - Model Releases, Benchmarks & AI Research ... · https://techjacksolutions.com/ai-news/technology/
- Sbfa2ffb7 · snippet · LLM Updates (November 2026) - AI Model Releases & Provider ... · https://lmmarketcap.com/llm-updates
- Sbbe5943e · snippet · Best Local LLMs in 2026: What You Can Run on a Mac mini, DGX ... · https://plotly.com/blog/best-local-llm-2026/
- Sea55fced · snippet · November 2026 AI Models: GPT-6.2, Gemini 4 Neon, Fable 5.2 · https://tecadmin.net/november-2026-ai-model-releases/

**Ручная оценка**

4 / 4 / 2 / 1 / 2 / 4 / 5 / 1 / 5 · Тематический поиск выполнен, но список по API-агрегатору нельзя выдавать за список доступных локальных весов. Было повторное чтение.

## p032-8192-smoke/r-pg/1

**Пользователь**

Чем PostgreSQL отличается от SQLite при одновременной записи данных несколькими пользователями?

**Ответ модели**

Основное различие — в модели доступа к файлам данных. **SQLite** хранит базу в одном файле и поддерживает одновременный доступ только через файловые блокировки: один клиент записывает, остальные ждут. **PostgreSQL** — это клиент-серверный движок с несколькими соединениями: каждый пользователь работает с отдельным соединением, а сервер управляет блокировками на уровне транзакций.

| Аспект | SQLite | PostgreSQL |
|---|---|---|
| Одновременная запись | Один writer в моменте; остальные блокируются | Многоwriter через серверный блокировщик |
| Механизм блокировок | Файловые блокировки (WAL mode) | Служба блокировок на уровне строк/страниц/таблиц |
| Изоляция транзакций | Ограниченная (read committed по умолчанию) | Выбор изоляции: READ COMMITTED, REPEATABLE READ и др. |
| Масштабирование | Подойдёт для небольших нагрузок | Подойдёт для высоких нагрузок и многопользовательских приложений |
| Обработка конфликтов | Блокировки и retry при `SQLITE_BUSY` | Блокировки, повторные попытки или ошибка deadlock/lock wait |

Для простых сценариев SQLite работает хорошо: один пользователь пишет, другие читают или ждут. PostgreSQL нужен, когда несколько клиентов одновременно пишут, и вы хотите, чтобы они работали параллельно, с предсказуемыми блокировками и изоляцией транзакций.

**Измерения**

- Время 12,12 с, до видимого текста 12,12 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 1623 вход / 329 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Ручная оценка**

5 / 5 / 5 / 3 / 4 / 4 / 5 / 5 / 5 · Верное основное различие и уместный прямой ответ. SQLite ошибочно приписан READ COMMITTED по умолчанию. [SQLite Isolation](https://www.sqlite.org/isolation.html)
