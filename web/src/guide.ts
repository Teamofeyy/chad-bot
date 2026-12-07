import type { GuideCard, GuideLink } from './types';

const portal = 'https://edu.donstu.ru/webapp/';
const maps = 'https://donstu.ru/university/inklyuzivnoye-obrazovaniye/dostupnaya-sreda/index11.php';
const entrances = 'https://donstu.ru/university/inklyuzivnoye-obrazovaniye/dostupnaya-sreda/ulk1.php';
const office = 'https://www.donstu.ru/university/struktura/priyemnaya-prorektora-po-uchebnoy-rabote/studencheskiy-ofis/';
const building = 'Донской государственный технический университет, пл. Гагарина, 1, Ростов-на-Дону';
const buildingRoute = `https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${encodeURIComponent(building)}`;
const campuses = 'https://international.donstu.ru/campus/';
const faculty = 'https://www.donstu.ru/university/faculties/linguistics/';
const access = 'https://www.donstu.ru/university/struktura/slugba-po-obshim-vopr/upravlenie-komplbezopasn/buro-propuskov/';

type GuideSection = {
  icon: 'compass' | 'people' | 'books';
  title: string;
  quick?: { title: string; text: string; link: GuideLink };
  items: GuideCard[];
};

export const guide: GuideSection[] = [
  {
    icon: 'compass',
    title: 'Перед парой',
    quick: {
      title: 'Расписание',
      text: 'В личном кабинете выбери группу и неделю.',
      link: ['Открыть личный кабинет', portal],
    },
    items: [
      {
        title: 'Корпус и аудитория',
        subtitle: 'Схема кампуса, маршрут и входы',
        text: 'Возьми полный номер аудитории из расписания и сверь корпус со схемой кампуса. Если корпус не указан, уточни у старосты или в деканате.\n\nГлавный корпус находится на пл. Гагарина, 1. Парадный вход над лестницей со стороны площади. Для входа без ступеней следуй вдоль бокового фасада по указателям доступности.',
        primary: ['Маршрут до главного корпуса', buildingRoute],
        links: [['Схема кампуса', maps], ['Входы и этажи главного корпуса', entrances], ['Другие корпуса ДГТУ', campuses], ['Студенческий офис · 1-452', office]],
      },
    ],
  },
  {
    icon: 'people',
    title: 'Документы и контакты',
    items: [
      {
        title: 'Пропуск', subtitle: 'Забыл, потерял или сломал карту',
        details: [
          { title: 'Забыл пропуск', text: 'В главном корпусе обратись в бюро пропусков. Оно находится в холле по адресу пл. Гагарина, 1. Объясни ситуацию и уточни порядок временного входа. Для другого корпуса уточни порядок у охраны или в бюро. Пн–пт, 08:30–17:00.', links: [['Позвонить в бюро', 'tel:+78632738603'], ['Контакты бюро', access]] },
          { title: 'Потерял или сломал карту', text: 'Если у тебя кампусная карта „Центр-инвест“, открой страницу карты ДГТУ, найди „Перевыпустить карту“ и выбери причину. Если карта потеряна, свяжись с поддержкой банка. Пока ждёшь новую карту, уточни временный вход в бюро пропусков.', links: [['Открыть форму перевыпуска', 'https://www.centrinvest.ru/for-individuals/cards/student-cards/donstu'], ['Позвонить в банк', 'tel:88002009109']] },
          { title: 'Ещё не получил пропуск', text: 'Уточни в студенческом офисе, готова ли твоя карта и где её получить. Если тебе нужно попасть на занятие сегодня, сначала уточни временный вход в бюро пропусков.', links: [['Контакты бюро', access]] },
        ],
      },
      {
        title: 'Студенческий офис', subtitle: 'Справки, документы и выплаты',
        text: 'Пл. Гагарина, 1 · ауд. 1-452 и 1-453 · пн–пт 08:30–17:00.\n\nСправку об обучении закажи в личном кабинете. По вопросам документов, выплат и пропусков занятий обратись в Студенческий офис.',
        primary: ['Открыть личный кабинет ДГТУ', portal],
        links: [['Позвонить в офис · +7 (863) 273-85-93', 'tel:+78632738593'], ['Контакты Студенческого офиса', office]],
      },
      {
        title: 'Деканат', subtitle: 'Уточнить группу и программу',
        text: '+7 (863) 238-15-08 · spu-47@donstu.ru. Пн–пт 08:30–17:00, перерыв 12:30–13:00. Сб 08:30–12:00.\n\nВ деканате можно уточнить группу и программу. Если идёшь лично, спроси номер аудитории по телефону.',
        links: [['Позвонить в деканат', 'tel:+78632381508'], ['Написать на почту', 'mailto:spu-47@donstu.ru'], ['Страница факультета', faculty]],
      },
    ],
  },
  {
    icon: 'books',
    title: 'Учёба и жизнь',
    items: [
      {
        title: 'Библиотека', subtitle: 'Где искать учебники и методички',
        text: 'Начни с каталога Научно-технической библиотеки. В нём можно искать учебники, методички и электронные издания. Порядок доступа и выдачи по корпусам описан в путеводителе библиотеки.',
        primary: ['Открыть библиотеку', 'https://ntb.donstu.ru/'],
        links: [['Как пользоваться библиотекой', 'https://ntb.donstu.ru/content/putevoditel-po-uslugam-i-udalennym-servisam-ntb']],
      },
      {
        title: 'Чат и наставники', subtitle: 'Где найти чат группы и к кому обратиться',
        text: 'Попроси ссылку на чат группы у старосты, наставника или в деканате. Если пока не знаешь, к кому обратиться, открой страницу студсовета ДГТУ. Там есть контакты студсовета факультета и команды адаптации первокурсников.',
        links: [['Студсовет ДГТУ', 'https://www.donstu.ru/for-students/stud-sovet/'], ['Контакты деканата', faculty]],
      },
      {
        title: 'Общежитие', subtitle: 'Как подать заявление и подготовиться к заселению',
        text: 'На странице „Заселение“ проверь сроки конкурса и список документов. Чтобы подать заявку, открой личный кабинет ДГТУ, заполни социальный паспорт и укажи приоритеты общежитий. Если срок прошёл, посмотри объявления о следующих конкурсах.',
        primary: ['Открыть порядок заселения', 'https://donstu.ru/university/struktura/priyemnaya-prorektora-po-adm-khoz-rabote/stud-gorodok/zaselenie/'],
        links: [['Открыть личный кабинет ДГТУ', portal], ['Новости Студенческого городка', 'https://hall.donstu.ru/news/']],
      },
    ],
  },
];
