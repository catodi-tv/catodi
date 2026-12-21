// Language and rating tables for index.ts. Plain constants, no I/O.

/**
 * ISO 639-1 languages that have an ISO 639-2 code: `<639-1> <639-2/T>[/<639-2/B>] <English name>[|<alias>…]`.
 * From the ISO 639-2 registration authority's public code list (loc.gov/standards/iso639-2).
 */
export const ISO = `aa aar Afar
ab abk Abkhazian
ae ave Avestan
af afr Afrikaans
ak aka Akan
am amh Amharic
an arg Aragonese
ar ara Arabic
as asm Assamese
av ava Avaric
ay aym Aymara
az aze Azerbaijani
ba bak Bashkir
be bel Belarusian
bg bul Bulgarian
bi bis Bislama
bm bam Bambara
bn ben Bengali|Bangla
bo bod/tib Tibetan
br bre Breton
bs bos Bosnian
ca cat Catalan|Valencian
ce che Chechen
ch cha Chamorro
co cos Corsican
cr cre Cree
cs ces/cze Czech
cu chu Church Slavic
cv chv Chuvash
cy cym/wel Welsh
da dan Danish
de deu/ger German
dv div Divehi|Dhivehi
dz dzo Dzongkha
ee ewe Ewe
el ell/gre Greek
en eng English
eo epo Esperanto
es spa Spanish|Castilian
et est Estonian
eu eus/baq Basque
fa fas/per Persian|Farsi
ff ful Fulah
fi fin Finnish
fj fij Fijian
fo fao Faroese
fr fra/fre French
fy fry Western Frisian|Frisian
ga gle Irish
gd gla Scottish Gaelic|Gaelic
gl glg Galician
gn grn Guarani
gu guj Gujarati
gv glv Manx
ha hau Hausa
he heb Hebrew
hi hin Hindi
ho hmo Hiri Motu
hr hrv Croatian
ht hat Haitian|Haitian Creole
hu hun Hungarian
hy hye/arm Armenian
hz her Herero
ia ina Interlingua
id ind Indonesian
ie ile Interlingue
ig ibo Igbo
ii iii Sichuan Yi
ik ipk Inupiaq
io ido Ido
is isl/ice Icelandic
it ita Italian
iu iku Inuktitut
ja jpn Japanese
jv jav Javanese
ka kat/geo Georgian
kg kon Kongo
ki kik Kikuyu
kj kua Kuanyama
kk kaz Kazakh
kl kal Kalaallisut|Greenlandic
km khm Khmer|Central Khmer
kn kan Kannada
ko kor Korean
kr kau Kanuri
ks kas Kashmiri
ku kur Kurdish
kv kom Komi
kw cor Cornish
ky kir Kyrgyz|Kirghiz
la lat Latin
lb ltz Luxembourgish
lg lug Ganda
li lim Limburgish
ln lin Lingala
lo lao Lao
lt lit Lithuanian
lu lub Luba-Katanga
lv lav Latvian
mg mlg Malagasy
mh mah Marshallese
mi mri/mao Maori
mk mkd/mac Macedonian
ml mal Malayalam
mn mon Mongolian
mr mar Marathi
ms msa/may Malay
mt mlt Maltese
my mya/bur Burmese
na nau Nauru
nb nob Norwegian Bokmal|Bokmal
nd nde North Ndebele
ne nep Nepali
ng ndo Ndonga
nl nld/dut Dutch|Flemish
nn nno Norwegian Nynorsk|Nynorsk
no nor Norwegian
nr nbl South Ndebele
nv nav Navajo
ny nya Chichewa|Nyanja
oc oci Occitan
oj oji Ojibwa
om orm Oromo
or ori Odia|Oriya
os oss Ossetian
pa pan Punjabi|Panjabi
pi pli Pali
pl pol Polish
ps pus Pashto
pt por Portuguese
qu que Quechua
rm roh Romansh
rn run Rundi
ro ron/rum Romanian|Moldavian
ru rus Russian
rw kin Kinyarwanda
sa san Sanskrit
sc srd Sardinian
sd snd Sindhi
se sme Northern Sami
sg sag Sango
si sin Sinhala|Sinhalese
sk slk/slo Slovak
sl slv Slovenian|Slovene
sm smo Samoan
sn sna Shona
so som Somali
sq sqi/alb Albanian
sr srp Serbian
ss ssw Swati
st sot Southern Sotho
su sun Sundanese
sv swe Swedish
sw swa Swahili
ta tam Tamil
te tel Telugu
tg tgk Tajik
th tha Thai
ti tir Tigrinya
tk tuk Turkmen
tl tgl Tagalog|Filipino
tn tsn Tswana
to ton Tongan|Tonga
tr tur Turkish
ts tso Tsonga
tt tat Tatar
tw twi Twi
ty tah Tahitian
ug uig Uyghur|Uighur
uk ukr Ukrainian
ur urd Urdu
uz uzb Uzbek
ve ven Venda
vi vie Vietnamese
vo vol Volapuk
wa wln Walloon
wo wol Wolof
xh xho Xhosa
yi yid Yiddish
yo yor Yoruba
za zha Zhuang
zh zho/chi Chinese|Mandarin
zu zul Zulu`;

/** Withdrawn or alternative codes still seen in files: old 639-1 codes, old 639-2/B codes, `fil`. */
export const ALIASES: Record<string, string> = { iw: "he", in: "id", ji: "yi", scc: "sr", scr: "hr", fil: "tl" };

/** Native names (spec "Codes"); `|` separates spellings. */
export const NATIVE: Record<string, string> = {
  en: "English",
  de: "Deutsch",
  it: "Italiano",
  fr: "Français",
  es: "Español|Castellano",
  pt: "Português",
  nl: "Nederlands|Vlaams",
  ja: "日本語|Nihongo",
  ru: "Русский|Russkiy",
  ko: "한국어|조선말|Hangugeo",
  zh: "中文|汉语|漢語|普通话|國語|Zhongwen",
  hi: "हिन्दी",
  ta: "தமிழ்",
  te: "తెలుగు",
  sv: "Svenska",
  da: "Dansk",
  no: "Norsk",
  fi: "Suomi",
  pl: "Polski",
  tr: "Türkçe",
  ar: "العربية",
  he: "עברית|Ivrit",
  cs: "Čeština|Česky",
  el: "Ελληνικά",
  hu: "Magyar",
  ro: "Română",
  uk: "Українська",
  bg: "Български",
  th: "ไทย",
  vi: "Tiếng Việt",
  id: "Bahasa Indonesia",
  ms: "Bahasa Melayu",
  ca: "Català",
  eu: "Euskara",
  gl: "Galego",
  hr: "Hrvatski",
  sr: "Српски|Srpski",
  sk: "Slovenčina",
  sl: "Slovenščina",
  et: "Eesti",
  lv: "Latviešu",
  lt: "Lietuvių",
  is: "Íslenska",
  nb: "Norsk bokmål",
  nn: "Norsk nynorsk",
  fa: "فارسی",
  ur: "اردو",
  bn: "বাংলা",
  mr: "मराठी",
  kn: "ಕನ್ನಡ",
  ml: "മലയാളം",
  tl: "Filipino|Tagalog",
};

/** Tags whose region matters for text and audio (spec "Codes"); script tags map here too. */
export const REGIONAL = new Set(["pt-BR", "zh-TW", "zh-HK", "fr-CA", "es-419"]);

/**
 * Folder-name words per language (core/files spec "language guess"): codes and names in en, de, it, fr, es, accents
 * removed, lower case. Smaller than ISO on purpose: two-letter words like `to`, `or`, `no` in folder names are
 * English, not Tongan or Odia.
 */
export const FOLDER_WORDS: Record<string, string> = {
  en: "en eng english englisch inglese anglais ingles",
  de: "de deu ger german deutsch tedesco allemand aleman",
  it: "it ita italian italienisch italiano italien",
  fr: "fr fra fre french franzosisch francese francais frances",
  es: "es spa spanish spanisch spagnolo espagnol espanol castellano",
  pt: "pt por portuguese portugiesisch portoghese portugais portugues",
  nl: "nl nld dut dutch niederlandisch olandese neerlandais neerlandes",
  ja: "ja jpn japanese japanisch giapponese japonais japones",
  ru: "ru rus russian russisch russo russe ruso",
};

/** Languages with an `<lang>-x-icu` collation in Postgres 17's ICU (from `pg_collation` on the test database). */
export const ICU =
  "af ak am ar as az be bg bm bn bo br bs ca ce cs cv cy da de dz ee el en eo es et eu fa ff fi fo fr fy ga gd gl " +
  "gu gv ha he hi hr hu hy ia id ig ii is it ja jv ka ki kk kl km kn ko ks ku kw ky lb lg ln lo lt lu lv mg mi mk " +
  "ml mn mr ms mt my nb nd ne nl nn no om or os pa pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sn so sq sr " +
  "su sv sw ta te tg th ti tk to tr tt ug uk ur uz vi wo xh yi yo zh zu";

/**
 * Minimum age per rating, per country (spec "Ratings" lists the boards). Keys are normalised: upper case, no spaces,
 * board prefix (`FSK`, `BBFC`) removed.
 */
const FSK = { "0": 0, "6": 6, "12": 12, "16": 16, "18": 18 };
export const RATINGS: Record<string, Record<string, number>> = {
  DE: FSK,
  AT: { ...FSK, "10": 10, "14": 14 },
  CH: FSK,
  IT: { T: 0, "6+": 6, "14+": 14, "18+": 18, VM14: 14, VM18: 18 },
  FR: { U: 0, TP: 0, "10": 10, "12": 12, "16": 16, "18": 18 },
  ES: { A: 0, TP: 0, APTA: 0, "7": 7, "12": 12, "16": 16, "18": 18, X: 18 },
  GB: { U: 0, UC: 0, PG: 8, "12A": 12, "12": 12, "15": 15, "18": 18, R18: 18 },
  US: {
    G: 0,
    PG: 8,
    "PG-13": 13,
    R: 17,
    "NC-17": 18,
    "TV-Y": 0,
    "TV-Y7": 7,
    "TV-G": 0,
    "TV-PG": 8,
    "TV-14": 14,
    "TV-MA": 17,
  },
};

/** The rating country when the person's language tag has no region (spec "Country"). */
export const COUNTRY_OF_LANG: Record<string, string> = { de: "DE", it: "IT", fr: "FR", es: "ES", en: "US" };
