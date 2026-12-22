import test from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage } from '../../src/jobmatch/language.js';

const SAMPLES = {
  en: 'We are looking for a backend engineer to join our platform team. You will design and build the services that power our product, and you will work with a small group of experienced colleagues.',
  de: 'Wir suchen einen Backend-Entwickler für unser Team in Berlin. Sie arbeiten mit einem erfahrenen Team und sind für die Entwicklung von Diensten verantwortlich, die nicht ausfallen dürfen.',
  fr: 'Nous recherchons un ingénieur logiciel pour rejoindre notre équipe à Paris. Vous travaillerez avec des collègues expérimentés dans un environnement qui valorise la qualité et la collaboration.',
  es: 'Buscamos un ingeniero de software para nuestro equipo en Madrid. Tendrás un puesto con mucha autonomía y trabajarás con las tecnologías más modernas de nuestra empresa.',
  pt: 'Estamos à procura de um engenheiro de software para a nossa equipe em Lisboa. Você vai trabalhar com tecnologias modernas e também terá uma vaga com muita autonomia, não apenas tarefas simples.',
  it: 'Cerchiamo un ingegnere software per il nostro team a Milano. Il ruolo prevede lavoro su progetti importanti e la nostra azienda offre molta esperienza e crescita professionale per tutti.',
  nl: 'Wij zoeken een software engineer voor ons team in Amsterdam. Je gaat werken aan een product dat door veel klanten wordt gebruikt, en ook aan de nieuwe diensten die we bouwen voor onze klanten.',
  pl: 'Szukamy inżyniera oprogramowania, który dołączy do naszego zespołu w Warszawie. Praca będzie polegać na rozwoju usług, które są ważne dla klientów, oraz na współpracy z innymi zespołami.',
  sv: 'Vi söker en systemutvecklare till vårt team i Stockholm. Du kommer att arbeta med tjänster som används av många och vi värdesätter erfarenhet, men också viljan att lära sig något nytt.',
  da: 'Vi søger en softwareudvikler til vores team i København. Du kommer til at arbejde med systemer, der bruges af mange, og vi lægger vægt på erfaring og på at du vil lære noget nyt hos os.',
  tr: 'İstanbul ofisimiz için deneyimli bir yazılım mühendisi arıyoruz. Bu rol için daha önce büyük sistemlerde çalışmış olan, ekibimize katkı sağlayacak ve yeni şeyler öğrenmek isteyen biri olmalısınız.',
  id: 'Kami mencari seorang insinyur perangkat lunak untuk bergabung dengan tim kami di Jakarta. Anda akan bekerja pada produk yang dipakai oleh banyak orang dan perusahaan kami menghargai pengalaman yang baik.',
  ja: 'ソフトウェアエンジニアを募集しています。私たちのチームで、多くのお客様に使っていただくサービスの開発をお任せします。経験のある方を歓迎します。',
  zh: '我们正在招聘一名软件工程师，加入我们在上海的团队。你将负责开发被众多用户使用的服务，并与经验丰富的同事一起工作。',
  ko: '저희 팀에 합류할 소프트웨어 엔지니어를 모집합니다. 많은 고객이 사용하는 서비스를 개발하게 되며 경험이 풍부한 동료들과 함께 일하게 됩니다.',
  ru: 'Мы ищем инженера-программиста в нашу команду в Москве. Вам предстоит разрабатывать сервисы, которыми пользуются многие клиенты, вместе с опытными коллегами.',
  ar: 'نحن نبحث عن مهندس برمجيات للانضمام إلى فريقنا في دبي. ستعمل على تطوير خدمات يستخدمها عدد كبير من العملاء مع زملاء ذوي خبرة.',
  he: 'אנחנו מחפשים מהנדס תוכנה שיצטרף לצוות שלנו בתל אביב. תפתח שירותים שבהם משתמשים לקוחות רבים ותעבוד עם עמיתים מנוסים.',
  th: 'เรากำลังมองหาวิศวกรซอฟต์แวร์เพื่อเข้าร่วมทีมของเราในกรุงเทพ คุณจะพัฒนาบริการที่ลูกค้าจำนวนมากใช้งานและทำงานร่วมกับเพื่อนร่วมงานที่มีประสบการณ์',
  el: 'Αναζητούμε μηχανικό λογισμικού για την ομάδα μας στην Αθήνα. Θα αναπτύσσετε υπηρεσίες που χρησιμοποιούν πολλοί πελάτες μαζί με έμπειρους συναδέλφους.',
};

test('one paragraph per language', () => {
  for (const [lang, text] of Object.entries(SAMPLES)) assert.equal(detectLanguage(text), lang, lang);
});

test('English with a German company name and city stays English', () => {
  const text = 'Müller Maschinenbau GmbH in München is hiring a mechanical engineer. You will work with our design team and own the testing of the machines that we ship to customers.';
  assert.equal(detectLanguage(text), 'en');
});

test('English posting with one French legal sentence stays English', () => {
  const text = `${SAMPLES.en} We offer a great package and you will have a say in what we build. Les candidats doivent avoir le droit de travailler en France.`;
  assert.equal(detectLanguage(text), 'en');
});

test('bilingual English/French is readable, so en', () => {
  const text = 'We are looking for a sales manager to join our team in Montreal. You will work with our clients and the team. Nous recherchons un directeur des ventes pour notre équipe à Montréal. Vous travaillerez avec nos clients et avec les équipes dans un environnement qui est ouvert.';
  assert.equal(detectLanguage(text), 'en');
});

test('no signal is und', () => {
  assert.equal(detectLanguage('Java, Python, SQL, Kubernetes, Docker, AWS, Terraform, PostgreSQL, Redis, Kafka, GraphQL'), 'und');
  for (const v of [undefined, null, 3, {}, [], '', '   ', 'Hello world', '12345 67890 '.repeat(20)]) assert.equal(detectLanguage(v), 'und');
});

test('a long English posting with a Japanese paragraph is en; Japanese with English product names stays ja', () => {
  const en = 'We are looking for a backend engineer to join our team. You will design and build the services that our customers use, and you will work with the people who have built them. ';
  const ja = 'ソフトウェアエンジニアを募集しています。私たちのチームで、多くのお客様に使っていただくサービスの開発をお任せします。経験のある方を歓迎します。'.repeat(8);
  assert.equal(detectLanguage(en.repeat(2) + ja), 'en');
  assert.equal(detectLanguage('私たちはKubernetesとDockerとAWSを使ってサービスを開発しています。経験のある方を歓迎します。チームで一緒に働きましょう。'), 'ja');
});
