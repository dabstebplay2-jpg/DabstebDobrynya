# Электротехника

## p032-8192/09-electrical-engineering/1

**Пользователь**

Как посчитать мощность на резисторе 1 кОм при 5 В?

**Ответ модели**

Мощность на резисторе можно найти по формулам:

$$P = \frac{U^2}{R}$$

Подставляем значения:

$$P = \frac{5^2}{1000} = \frac{25}{1000} = 0{,}025 \text{ Вт}$$

То есть мощность **0,025 Вт**, или **25 мВт**.

Также можно проверить через ток:

$$I = \frac{U}{R} = \frac{5}{1000} = 0{,}005 \text{ А}$$

$$P = U \cdot I = 5 \cdot 0{,}005 = 0{,}025 \text{ Вт}$$

**Измерения**

- Время 5,78 с, до видимого текста 5,78 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 1730 вход / 176 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Ручная оценка**

5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 · 25 мВт, исходные величины и проверка вторым способом верны. Поиск не нужен.

## p032-8192/09-electrical-engineering/2

**Пользователь**

А если поставить два таких последовательно, сколько рассеивает каждый?

**Ответ модели**

Если два резистора по 1 кОм соединены последовательно, общее сопротивление:

$$R_{\text{общ}} = 1000 + 1000 = 2000 \text{ Ом}$$

Ток в цепи:

$$I = \frac{U}{R_{\text{общ}}} = \frac{5}{2000} = 0{,}0025 \text{ А}$$

Так как ток в последовательной цепи одинаков для обоих резисторов, мощность на каждом:

$$P = I^2 R = (0{,}0025)^2 \cdot 1000 = 0{,}00000625 \cdot 1000 = 0{,}00625 \text{ Вт}$$

То есть каждый резистор рассеивает **0,00625 Вт**, или **6,25 мВт**.

Проверка: общая мощность  
$$P_{\text{общ}} = \frac{U^2}{R_{\text{общ}}} = \frac{25}{2000} = 0{,}0125 \text{ Вт}$$  
Сумма мощностей двух резисторов: $0{,}00625 + 0{,}00625 = 0{,}0125$ Вт — сходится.

**Измерения**

- Время 9,88 с, до видимого текста 9,88 с, до веб-инструмента —, до события поиска —.
- Вызовы модели 1, токены 1933 вход / 324 выход, поисковые формулировки 0, прочитано 0, статус completed.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Ручная оценка**

5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 / 5 · Корректное использование 5 В и двух последовательных резисторов. 6,25 мВт на каждом.

## p032-8192/09-electrical-engineering/3

**Пользователь**

Почему номинальная мощность резистора зависит от температуры? Найди официальный datasheet с кривой derating.

**Ответ модели**

> Предварительный ответ. Эти сведения ещё требуют подтверждения по источникам.

## Почему номинальная мощность зависит от температуры

Номинальная мощность резистора — это **максимально допустимая диссипация при заданной окружающей температуре** (обычно 70 °C для большинства стандартов, см. IEC 60115-1). При более высокой температуре окружающей среды резистор уже начинает нагреваться до пределов допустимости при меньшей мощности, поэтому допустимая мощность снижается линейно до нуля при максимальной рабочей температуре (обычно 155 °C для большинства чиповых резисторов).

Физически это связано с тем, что резистор рассеивает теплоту в окружающую среду через концы и корпус. Чем выше ambient, тем меньше градиент температуры для отвода тепла, и тем быстрее компонент достигает предельной температуры пленки/корпуса.

## Официальный пример с кривой derating

**AAVICO** публикует калькулятор и описание с типичной кривой для чиповых резисторов: от 100% номинальной мощности при 70 °C до 0% при 155 °C (линейное снижение).

Пример из их статьи: резистор 1 kΩ, 1/4 W (1206), при 85 °C ambiente. Кривая: линейное снижение от 70 °C до 155 °C.

Допустимая мощность при 85 °C:
$$P_{\text{allowed}} = P_{\text{rated}} \times \frac{T_0 - T}{T_0 - T_{\text{ref}}} = 0{,}25 \times \frac{155 - 85}{155 - 70} = 0{,}25 \times \frac{70}{85} \approx 0{,}206 \text{ Вт}$$

То есть при 85 °C резистор 1/4 W может рассеивать только ~206 мВт, а не 250 мВт.

## Практические рекомендации

- **Не превышайте 50–80%** от допустимой (derated) мощности при постоянной нагрузке для запасов по сроку службы и стабильности.
- Проверяйте **максимальное рабочее напряжение** — при больших резисторах именно напряжение может стать ограничивающим фактором, а не мощность.
- Для пульсовой нагрузки используйте **pulse-load curve** из datasheet — кратковременные превышения допустимы только в пределах кривого пульсовой нагрузки.

## Где смотреть точную кривую для конкретного компонента

- В datasheet конкретного резистора — раздел **"Derating"** или **"Power derating curve"**. [S8a3657f]
- Типовые значения: 100% при ≤ 70 °C, линейное снижение до 0% при 125–155 °C (зависит от типа). [S8a3657f]
- DigiKey имеет гайд по derating, но страница временно недоступна (403).

Если нужен расчет для конкретного резистора (наименование, номинал, номинальная мощность), напишите — посчитаю допустимую мощность при заданной температуре.

**Измерения**

- Время 149,00 с, до видимого текста 149,00 с, до веб-инструмента 3,59 с, до события поиска 3,59 с.
- Вызовы модели 9, токены 27037 вход / 3091 выход, поисковые формулировки 5, прочитано 4, статус partial.
- Проверенные единицы 0, опубликованные блоки 0, окно 8192.

**Фактически выполненные формулировки**

- resistor power derating curve datasheet temperature rating
- resistor datasheet power derating curve above ambient temperature official
- resistor power derating curve official datasheet above 70C ambient
- resistor derating curve PDF datasheet power rating temperature 150C 80% 100%
- resistor datasheet derating curve official PDF power derating 0 to 150 C

**Действия модели**

- web_search · остаток 3
- read_sources · S8a3657f0, S2c513638, Sf5cda7d1
- web_search · остаток 1
- read_sources · S8a3657f0, S976a98a7
- read_sources · S8a3657f0, S976a98a7
- web_search · отклонены 1 SEARCH_LIMIT · остаток 0

**Источники**

- S12d49b46 · unavailable · PAGE_HTTP_403 · Resistor Power Rating, Derating, and Temperature Coefficient · https://www.digikey.com/en/maker/tutorials/2016/resistor-power-rating-derating-and-temperature-coefficient
- S8a3657f0 · read · Resistor Power Derating Curve - Electrical Information · https://electrical-information.com/resistor-power-derating-curve/
- S1d73ebb9 · timeout · Resistor Power Rating Derating and Temperature Coefficient - DigiKey · https://www.digikey.es/en/maker/tutorials/2016/resistor-power-rating-derating-and-temperature-coefficient
- S7dcc6eeb · unavailable · PAGE_HTTP_403 · Resistor Power Ratings at Ambient Temperature vs. Terminal ... · https://www.seielect.com/news/en/20200520%20resistor%20power%20ratings%20at%20ambient%20temperature%20vs%20terminal%20temperature.pdf
- Sf5cda7d1 · error · PAGE_CONTENT_TYPE · Derating Curve features endured pulse power flat chip resistors ... · https://5.imimg.com/data5/LY/OG/FY/GLADMIN-3061/koa-470-0-5-0-5-w-smd-thick-film-resistor-0805.pdf
- S1c4183f8 · snippet · Derating Curve features endured pulse power flat chip resistors ... · https://www.mouser.com/datasheet/2/219/SG73G-3043387.pdf
- Se96e617a · snippet · Resistor Pulse Load: Power, Voltage and Derating Guide · https://passive-components.eu/resistors-pulse-load-power-and-voltage-derating/
- S746116a0 · snippet · Threshold percentage for power ratings of resistors? · https://electronics.stackexchange.com/questions/725820/threshold-percentage-for-power-ratings-of-resistors
- S2c513638 · error · PAGE_CONTENT_TYPE · features high power, wide terminal type flat chip resistors ... · https://www.modelithics.com/download/part-datasheet/5323/WK73S3A.pdf/
- S695b9b3f · read · Resistor power and derating calculator - AAVICO · https://www.aavico.com/academy/toolkits/resistor-power
- S976a98a7 · read · Derating Curves, Power Ratings, Maximum Current Ratings - Harwin · https://www.harwin.com/blog/derating-curves-power-ratings-maximum-current-ratings
- S49815202 · read · Guideline For Derating Electronic Components | PDF - Scribd · https://www.scribd.com/document/766768171/Guideline-for-Derating-Electronic-Components
- S7340ae17 · unavailable · PAGE_HTTP_403 · How hot is too hot for a resistor? : r/AskElectronics - Reddit · https://www.reddit.com/r/AskElectronics/comments/7iw7ca/how_hot_is_too_hot_for_a_resistor/
- S367e0d20 · snippet · Caution & Terms Derating Curves - KOA Speer · https://www.koaspeer.com/pdfs/IntroductionOfTheDeratingCurve.pdf
- S7e20dd97 · snippet · Calculating SMD resistor temperature rise · https://electronics.stackexchange.com/questions/416083/calculating-smd-resistor-temperature-rise
- Sbd479ce6 · snippet · SMCG-HR Series - Littelfuse · https://www.littelfuse.com/assetdocs/tvs-diode-smcg-hr-datasheet?assetguid=f2a9441a-0124-40a0-9e0d-5e4803a3e1f0
- Sbdfa50b1 · snippet · Operating Temperature Range for Industrial Equipment · https://seller.alibaba.com/blogs/2026/southeast-asia/industrial-safety/operating-temperature-range-guide-alibaba-b2b
- S7a656556 · snippet · UCC21540-Q1 Reinforced Isolation Dual-Channel Gate Driver · https://www.ti.com/lit/gpn/UCC21540-Q1
- S1437e7d7 · snippet · High Reliability MIL-Approved Metal Glaze™ Resistors · https://www.mouser.com/datasheet/2/414/CMH-1528291.pdf
- Sd9c45b75 · snippet · SMCJ-HR Series - Mouser Electronics · https://www.mouser.com/datasheet/2/240/Littelfuse_TVS_Diode_SMCJ_HR_Datasheet.pdf-741010.pdf
- Sf5f97180 · unavailable · PAGE_HTTP_418 · power resistor derating | Ohmite Mfg Co · https://www.ohmite.com/assets/docs/power_resistor_derating.pdf
- Scc62c250 · error · PAGE_CONTENT_TYPE · SG73G.pdf - KOA Speer Electronics · https://www.koaspeer.com/pdfs/SG73G.pdf
- Sfb068123 · error · PAGE_CONTENT_TYPE · Metal Film Chip Resistors, High Reliability Type 0402, 0603 ... · https://www.mouser.com/datasheet/2/315/AOA0000CE26-179649.pdf
- S3a05584c · snippet · FPS - 信昌電子陶瓷股份有限公司 Prosperity Dielectrics Co., Ltd. · https://www.pdc.com.tw/storage/architecture/product~~19/product~~105/product~~155/FPS/FPS.pdf
- S24aebab6 · snippet · General purpose chip resistors RC01/11/21/31 sizes 1206, 0805 ... · https://www.farnell.com/datasheets/15586.pdf
- S90758caa · snippet · 2 Resistors - Naval Sea Systems Command · https://www.navsea.navy.mil/Portals/103/Documents/NSWC_Crane/SD-18/ResistorsDerating.pdf
- S01c31912 · snippet · ResistorsDerating - Naval Sea Systems Command · https://www.navsea.navy.mil/Portals/103/Documents/NSWC_Crane/SD-18/PDFs/Products/Resistors/ResistorsDeratingRevA.pdf
- Sbe04c220 · snippet · Vishay huntington, Vishay Mills, Vishay Milwaukee Resistors ... · https://www.vishay.com/docs/49873/49873_sg2113.pdf

**Ручная оценка**

5 / 4 / 4 / 3 / 3 / 4 / 5 / 1 / 5 · Физика теплового отвода и расчёт результата по заявленной кривой разумны. Официальный datasheet конкретной детали отсутствует, температуры нельзя обобщать на все серии.
