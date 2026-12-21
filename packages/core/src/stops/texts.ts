import type { Language } from '../settings.ts';
import { type RecognisedStop, type StopCause, sharedCause } from './cause.ts';

/** An explanation for a person who does not know Klipper. */
export interface StopText {
  /** What happened. */
  what: string;
  /** Which printers stopped at the same moment and what that means; null when none did. */
  together: string | null;
  /** What to check, in order; one to three. */
  checks: string[];
}

type Told = (subject: string | null) => { what: string; checks: string[] };

const HEATER: Record<Language, (heater: string | null) => string> = {
  en: (heater) =>
    heater === null
      ? 'A heater'
      : heater === 'heater_bed'
        ? 'The bed'
        : /^extruder\d*$/.test(heater)
          ? 'The nozzle'
          : `The heater “${heater}”`,
  uk: (heater) =>
    heater === null
      ? 'Нагрівач'
      : heater === 'heater_bed'
        ? 'Стіл'
        : /^extruder\d*$/.test(heater)
          ? 'Сопло'
          : `Нагрівач «${heater}»`,
};

/** "the probe" or "the Z endstop"; Klipper names an axis or a stepper such as `stepper_z1`. */
const SENSOR: Record<Language, (name: string | null) => string> = {
  en: (name) =>
    name === null
      ? 'the endstop'
      : name === 'probe'
        ? 'the probe'
        : `the ${name.replace(/^stepper_/, '').toUpperCase()} endstop`,
  uk: (name) =>
    name === null
      ? 'кінцевий датчик'
      : name === 'probe'
        ? 'датчик рівня столу'
        : `кінцевий датчик осі ${name.replace(/^stepper_/, '').toUpperCase()}`,
};

/** The driver's motor in brackets, as Klipper names it. */
const motor = (name: string | null) => (name === null ? '' : ` (${name})`);

const TEXTS: Record<Language, Record<StopCause, Told>> = {
  en: {
    board_lost: () => ({
      what: 'The printer lost contact with its control board.',
      checks: [
        'Check the power to the printer: the switch, the plug, the extension lead.',
        'Switch the printer off and check the cable to the control board, if it is a separate one.',
        'Then switch it on and restart the firmware.',
      ],
    }),
    board_unreachable: () => ({
      what: 'The printer’s computer cannot reach the control board.',
      checks: [
        'Switch the printer off, wait half a minute and switch it on again.',
        'If that does not help, switch the printer off again and check the control board’s power and cable.',
      ],
    }),
    board_waiting: () => ({
      what: 'The control board is still stopped after an earlier fault or an emergency stop.',
      checks: ['Make sure what stopped the printer before is fixed.', 'Restart the firmware.'],
    }),
    emergency_stop: () => ({
      what: 'Someone, or a program, pressed emergency stop. The printer itself did not report a fault.',
      checks: [
        'Find out who stopped it and why.',
        'Look the printer over: the bed, the nozzle, the filament.',
        'Then restart the firmware.',
      ],
    }),
    heater_slow: (subject) => ({
      what: `${HEATER.en(subject)} is not warming up as fast as it should.`,
      checks: [
        'Let it cool down, switch the printer off and unplug it, then check the wires of the heater and of its temperature sensor.',
        'Check that nothing cools it: a draught, a fan that blows at it, a missing silicone sock.',
        'Stay near the printer the next time it warms up.',
      ],
    }),
    sensor_out_of_range: () => ({
      what: 'A temperature sensor shows a value that cannot be right, so the printer switched its heaters off.',
      checks: [
        'Switch the printer off and unplug it, then check the wires and the plugs of the nozzle’s and the bed’s temperature sensors.',
        'If they are fine, the sensor may need to be replaced.',
      ],
    }),
    driver_silent: (subject) => ({
      what: `A motor driver${motor(subject)} stopped answering.`,
      checks: [
        'Check the power to the printer: the switch, the plug, the extension lead.',
        'Switch the printer off, wait half a minute and switch it on again.',
        'If it happens again, have the motor driver on the control board checked.',
      ],
    }),
    driver_error: (subject) => ({
      what: `A motor driver${motor(subject)} reported a fault, such as overheating or a short circuit.`,
      checks: [
        'Switch the printer off and unplug it, then check that the axis moves freely.',
        'With the printer off, check the motor’s cable and plug.',
        'Switch it on and check that the fan of the control board turns.',
      ],
    }),
    host_too_slow: () => ({
      what: 'The printer’s computer did not send commands to the control board in time.',
      checks: [
        'Restart the firmware. A single case may never come back.',
        'If it repeats, check the computer’s power supply and whether it overheats.',
        'With the printer off, check the cable to the control board, if it is a separate one.',
      ],
    }),
    no_trigger: (subject) => ({
      what: `The printer moved as far as it could, and ${SENSOR.en(subject)} did not react.`,
      checks: [
        'Check that nothing blocks the movement.',
        `With the printer off, check that ${SENSOR.en(subject)} is in place and its wire is plugged in.`,
      ],
    }),
    probe_uneven: () => ({
      what: 'The printer measured the same spot of the bed several times and got different heights.',
      checks: [
        'Clean the nozzle and the probe: stuck plastic changes the reading.',
        'Check that the probe, the nozzle and the bed are not loose.',
      ],
    }),
    move_out_of_range: () => ({
      what: 'The print told the head to go outside the printer’s limits.',
      checks: [
        'Check that the file was sliced for this printer.',
        'Check where the parts lie on the plate in the slicer.',
      ],
    }),
    cold_extrude: () => ({
      what: 'The print tried to push filament through a nozzle that was too cold.',
      checks: [
        'Check the nozzle temperature in the filament settings of the slicer.',
        'Check that the start code in the slicer heats the nozzle before it prints.',
      ],
    }),
  },
  uk: {
    board_lost: () => ({
      what: 'Принтер втратив зв’язок зі своєю платою керування.',
      checks: [
        'Перевірте живлення принтера: вимикач, вилку, подовжувач.',
        'Вимкніть принтер і перевірте кабель до плати керування, якщо вона окрема.',
        'Потім увімкніть його й перезапустіть прошивку.',
      ],
    }),
    board_unreachable: () => ({
      what: 'Комп’ютер принтера не може достукатися до плати керування.',
      checks: [
        'Вимкніть принтер, зачекайте пів хвилини й увімкніть знову.',
        'Якщо не допомогло, знову вимкніть принтер і перевірте живлення й кабель плати керування.',
      ],
    }),
    board_waiting: () => ({
      what: 'Плата керування досі зупинена після попередньої несправності чи аварійної зупинки.',
      checks: ['Переконайтеся, що причину попередньої зупинки усунено.', 'Перезапустіть прошивку.'],
    }),
    emergency_stop: () => ({
      what: 'Хтось або якась програма натиснули аварійну зупинку. Сам принтер про несправність не повідомляв.',
      checks: [
        'З’ясуйте, хто його зупинив і чому.',
        'Огляньте принтер: стіл, сопло, філамент.',
        'Потім перезапустіть прошивку.',
      ],
    }),
    heater_slow: (subject) => ({
      what: `${HEATER.uk(subject)} нагрівається повільніше, ніж ${/^extruder\d*$/.test(subject ?? '') ? 'мало' : 'мав'} би.`,
      checks: [
        'Дайте охолонути, вимкніть принтер з розетки, а тоді перевірте дроти нагрівача і його датчика температури.',
        'Перевірте, чи ніщо його не охолоджує: протяг, вентилятор, що дме на нього, відсутній силіконовий чохол.',
        'Під час наступного нагріву побудьте біля принтера.',
      ],
    }),
    sensor_out_of_range: () => ({
      what: 'Датчик температури показує неможливе значення, тож принтер вимкнув нагрівачі.',
      checks: [
        'Вимкніть принтер з розетки й перевірте дроти та роз’єми датчиків температури сопла і столу.',
        'Якщо вони цілі, можливо, датчик треба замінити.',
      ],
    }),
    driver_silent: (subject) => ({
      what: `Драйвер мотора${motor(subject)} перестав відповідати.`,
      checks: [
        'Перевірте живлення принтера: вимикач, вилку, подовжувач.',
        'Вимкніть принтер, зачекайте пів хвилини й увімкніть знову.',
        'Якщо це повториться, драйвер мотора на платі керування треба перевірити.',
      ],
    }),
    driver_error: (subject) => ({
      what: `Драйвер мотора${motor(subject)} повідомив про несправність, наприклад перегрів чи коротке замикання.`,
      checks: [
        'Вимкніть принтер з розетки й перевірте, чи вісь рухається вільно.',
        'На вимкненому принтері перевірте кабель і роз’єм мотора.',
        'Увімкніть і перевірте, чи крутиться вентилятор плати керування.',
      ],
    }),
    host_too_slow: () => ({
      what: 'Комп’ютер принтера не встиг вчасно надіслати команди платі керування.',
      checks: [
        'Перезапустіть прошивку. Поодинокий випадок може й не повторитися.',
        'Якщо повторюється, перевірте блок живлення комп’ютера і чи він не перегрівається.',
        'На вимкненому принтері перевірте кабель до плати керування, якщо вона окрема.',
      ],
    }),
    no_trigger: (subject) => ({
      what: `Принтер проїхав, скільки міг, а ${SENSOR.uk(subject)} не спрацював.`,
      checks: [
        'Перевірте, чи ніщо не заважає руху.',
        `На вимкненому принтері перевірте, чи ${SENSOR.uk(subject)} на місці та чи під’єднаний його дріт.`,
      ],
    }),
    probe_uneven: () => ({
      what: 'Принтер кілька разів виміряв те саме місце столу й отримав різну висоту.',
      checks: [
        'Почистьте сопло й датчик: налиплий пластик змінює показ.',
        'Перевірте, чи не хитаються датчик, сопло і стіл.',
      ],
    }),
    move_out_of_range: () => ({
      what: 'Файл друку відправив голову за межі принтера.',
      checks: [
        'Перевірте, чи файл нарізано саме для цього принтера.',
        'Перевірте в слайсері, як деталі лежать на плиті.',
      ],
    }),
    cold_extrude: () => ({
      what: 'Файл друку намагався подати філамент через надто холодне сопло.',
      checks: [
        'Перевірте температуру сопла в налаштуваннях філаменту у слайсері.',
        'Перевірте, чи стартовий код у слайсері гріє сопло перед друком.',
      ],
    }),
  },
};

const TOGETHER: Record<Language, (names: string) => string> = {
  en: (names) => `${names} stopped at the same moment, so start with the power they share.`,
  uk: (names) => `Тієї ж миті зупинився ще й ${names}, тож почніть зі спільного живлення.`,
};
const TOGETHER_MANY_UK = (names: string) =>
  `Тієї ж миті зупинилися ще й ${names}, тож почніть зі спільного живлення.`;

/** Explains a stop in the reader's language; `together` names the printers that stopped with it. */
export function stopText(
  stop: RecognisedStop,
  together: readonly string[],
  language: Language,
): StopText {
  const told = TEXTS[language][stop.cause](stop.subject);
  const names = together.join(', ');
  const say = language === 'uk' && together.length > 1 ? TOGETHER_MANY_UK : TOGETHER[language];
  return {
    ...told,
    together: together.length === 0 || !sharedCause(stop.cause) ? null : say(names),
  };
}
