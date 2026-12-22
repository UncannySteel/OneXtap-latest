// Non-Latin scripts: more than 30% of the letters in one script decides.
const SCRIPTS = [
  ['ko', /\p{Script=Hangul}/gu],
  ['ru', /\p{Script=Cyrillic}/gu],
  ['ar', /\p{Script=Arabic}/gu],
  ['he', /\p{Script=Hebrew}/gu],
  ['th', /\p{Script=Thai}/gu],
  ['el', /\p{Script=Greek}/gu],
];
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HAN = /\p{Script=Han}/gu;

// Common function words, each picked so no other listed language uses it.
const WORDS = {
  en: 'the and with you your our will are have that this from who their about',
  de: 'und mit für wir ein eine ist nicht auf von bei sie oder sind sich',
  fr: 'les des et nous vous pour avec dans est une qui aux notre votre',
  es: 'el los las y nuestro nuestra trabajo más también empresa años puesto sus equipo',
  pt: 'não uma você nosso nossa trabalho são também experiência com os pelo vaga equipe',
  it: 'che sono nostro nostra lavoro azienda esperienza della delle gli siamo cerchiamo ruolo più',
  nl: 'het een van voor met wij ook zijn onze wordt naar werken vacature',
  pl: 'się jest oraz dla jako przez pracy nasz będzie lub czy który także',
  sv: 'och att är ett inte för till av erfarenhet våra vår söker oss',
  da: 'og ikke af til der for vores erfaring søger hos være os vil stillingen',
  tr: 'bir ve için ile bu olarak daha veya deneyim olan gibi arıyoruz ekibimize',
  id: 'yang untuk dengan kami anda dalam akan pengalaman perusahaan atau dari ini itu pada',
};
const LANG_OF = new Map(Object.entries(WORDS).flatMap(([lang, list]) => list.split(' ').map((w) => [w, lang])));

const count = (text, re) => text.match(re)?.length ?? 0;

function wordHits(t) {
  const hits = { total: 0 };
  for (const [w] of t.toLowerCase().matchAll(/[a-z\u00e0-\u024f]+/g)) {
    const lang = LANG_OF.get(w);
    if (lang) {
      hits[lang] = (hits[lang] ?? 0) + 1;
      hits.total++;
    }
  }
  return hits;
}

// English wins ties and anything with at least 40% of the top count (a bilingual posting is readable).
function byWords({ total, ...hits }) {
  if (total < 3) return 'und';
  const [best, top] = Object.entries(hits).sort((a, b) => b[1] - a[1])[0];
  return (hits.en ?? 0) >= top * 0.4 ? 'en' : best;
}

export function detectLanguage(text) {
  if (typeof text !== 'string') return 'und';
  const t = text.slice(0, 1500);
  const hits = wordHits(t);
  // Fast path: 8+ English function words make it English, whatever scripts also appear.
  if (hits.en >= 8 && byWords(hits) === 'en') return 'en';
  const letters = count(t, /\p{L}/gu);
  if (letters < 40) return 'und';

  const kana = count(t, KANA);
  const han = count(t, HAN);
  if ((kana ? kana + han : 0) > letters * 0.3) return 'ja';
  if (!kana && han > letters * 0.3) return 'zh';
  for (const [lang, re] of SCRIPTS) if (count(t, re) > letters * 0.3) return lang;
  return byWords(hits);
}
