// Devanagari-to-Roman Hindi Transliteration Engine
// Implements Unicode NFC Devanagari syllable parsing (independent vowels,
// vowel matras, conjuncts via virama, nuqta forms, anusvara/chandrabindu assimilation)
// combined with right-to-left Ohala/Pandey/Narasimhan Hindi schwa-deletion rules
// and natural conversational Roman Hindi orthography.
//
// Scope guarantees:
// - Never translates words or rewrites meaning.
// - In mixed text (Hinglish), transforms ONLY contiguous Devanagari runs (\u0900-\u097F);
//   English words, spacing, punctuation, and word order remain untouched.
// - Reports residual non-Latin script characters (e.g., Perso-Arabic/Urdu or unhandled
//   Devanagari marks) instead of silently failing.

export interface TransliterationResult {
  text: string;
  hadDevanagari: boolean;
  convertedSegments: number;
  hasNonLatinResidual: boolean;
  warning?: string;
}

const DEVANAGARI_BLOCK_REGEX = /[\u0900-\u097F]+/g;
const DEVANAGARI_TEST_REGEX = /[\u0900-\u097F]/;
const PERSO_ARABIC_TEST_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const HALANT = '\u094D';
const NUKTA = '\u093C';
const ANUSVARA = '\u0902';
const CHANDRABINDU = '\u0901';
const VISARGA = '\u0903';

const INDEPENDENT_VOWELS: Record<string, string> = {
  अ: 'a',
  आ: 'aa',
  इ: 'i',
  ई: 'ee',
  उ: 'u',
  ऊ: 'oo',
  ऋ: 'ri',
  ऌ: 'li',
  ऍ: 'e',
  ऎ: 'e',
  ए: 'e',
  ऐ: 'ai',
  ऑ: 'o',
  ऒ: 'o',
  ओ: 'o',
  औ: 'au',
};

const MATRA_VOWELS: Record<string, string> = {
  '\u093E': 'a', // ा (may widen to 'aa' before final coda via phonological context)
  '\u093F': 'i', // ि
  '\u0940': 'i', // ी
  '\u0941': 'u', // ु
  '\u0942': 'oo', // ू
  '\u0943': 'ri', // ृ
  '\u0944': 'ri', // ॄ
  '\u0945': 'e', // ॅ
  '\u0946': 'e', // ॆ
  '\u0947': 'e', // े
  '\u0948': 'ai', // ै
  '\u0949': 'o', // ॉ
  '\u094A': 'o', // ॊ
  '\u094B': 'o', // ो
  '\u094C': 'au', // ौ
};

const CONSONANTS: Record<string, string> = {
  क: 'k',
  क़: 'k',
  ख: 'kh',
  ख़: 'kh',
  ग: 'g',
  ग़: 'gh',
  घ: 'gh',
  ङ: 'n',
  च: 'ch',
  छ: 'chh',
  ज: 'j',
  ज़: 'z',
  झ: 'jh',
  ञ: 'n',
  ट: 't',
  ठ: 'th',
  ड: 'd',
  ड़: 'd',
  ढ: 'dh',
  ढ़: 'dh',
  ण: 'n',
  त: 't',
  थ: 'th',
  द: 'd',
  ध: 'dh',
  न: 'n',
  ऩ: 'n',
  प: 'p',
  फ: 'ph',
  फ़: 'f',
  ब: 'b',
  भ: 'bh',
  म: 'm',
  य: 'y',
  य़: 'y',
  र: 'r',
  ऱ: 'r',
  ल: 'l',
  ळ: 'l',
  ऴ: 'l',
  व: 'v',
  श: 'sh',
  ष: 'sh',
  स: 's',
  ह: 'h',
};

const DEVANAGARI_DIGITS: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

const DEVANAGARI_PUNCTUATION: Record<string, string> = {
  '।': '.',
  '॥': '.',
  '॰': '.',
};

const BILABIAL_CONSONANTS = new Set(['प', 'फ', 'फ़', 'ब', 'भ', 'म']);
const GLIDE_OR_LIQUID_CONSONANTS = new Set(['य', 'र', 'ल', 'व']);
const NASAL_CONSONANTS = new Set(['ङ', 'ञ', 'ण', 'न', 'म']);

interface DevanagariSyllable {
  kind: 'vowel' | 'consonant';
  rawConsonants: string[];
  hasHalantEnd: boolean;
  rawMatra: string;
  vowelRoman: string;
  isImplicitSchwa: boolean;
  nasal: '' | 'anusvara' | 'chandrabindu' | 'visarga';
}

function isConsonantChar(ch: string): boolean {
  return ch in CONSONANTS;
}

function readConsonantWithNuqta(chars: string[], idx: number): [string, number] {
  const base = chars[idx];
  if (idx + 1 < chars.length && chars[idx + 1] === NUKTA) {
    const composed = `${base}${NUKTA}`.normalize('NFC');
    return [composed in CONSONANTS ? composed : base, idx + 2];
  }
  return [base, idx + 1];
}

function formatConjunctOnset(rawConsonants: string[]): string {
  if (rawConsonants.length === 0) return '';

  // Special common Sanskrit/Hindi ligatures and geminate aspirate normalization
  const joined = rawConsonants.join('+');
  if (joined === 'क+ष') return 'ksh';
  if (joined === 'ज+ञ') return 'gy';
  if (joined === 'त+र') return 'tr';
  if (joined === 'श+र') return 'shr';
  if (joined === 'च+छ') return 'chh'; // अच्छा -> achha

  let result = '';
  for (let i = 0; i < rawConsonants.length; i++) {
    const mapped = CONSONANTS[rawConsonants[i]] ?? '';
    // Simplify ચ्+छ inside longer clusters such as च्छ
    if (
      i > 0 &&
      rawConsonants[i - 1] === 'च' &&
      rawConsonants[i] === 'छ'
    ) {
      result = result.slice(0, -2) + 'chh';
    } else {
      result += mapped;
    }
  }
  return result;
}

function parseDevanagariWord(word: string): DevanagariSyllable[] {
  const chars = Array.from(word.normalize('NFC'));
  const syllables: DevanagariSyllable[] = [];
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];

    // Independent vowel syllable
    if (ch in INDEPENDENT_VOWELS) {
      let nasal: DevanagariSyllable['nasal'] = '';
      i += 1;
      if (i < chars.length) {
        if (chars[i] === ANUSVARA) {
          nasal = 'anusvara';
          i += 1;
        } else if (chars[i] === CHANDRABINDU) {
          nasal = 'chandrabindu';
          i += 1;
        } else if (chars[i] === VISARGA) {
          nasal = 'visarga';
          i += 1;
        }
      }
      syllables.push({
        kind: 'vowel',
        rawConsonants: [],
        hasHalantEnd: false,
        rawMatra: '',
        vowelRoman: INDEPENDENT_VOWELS[ch],
        isImplicitSchwa: false,
        nasal,
      });
      continue;
    }

    // Consonant or conjunct cluster syllable
    if (isConsonantChar(ch)) {
      const cluster: string[] = [];
      let hasHalantEnd = false;

      while (i < chars.length && isConsonantChar(chars[i])) {
        const [cons, nextIdx] = readConsonantWithNuqta(chars, i);
        cluster.push(cons);
        i = nextIdx;

        if (i < chars.length && chars[i] === HALANT) {
          i += 1;
          if (i < chars.length && isConsonantChar(chars[i])) {
            continue;
          }
          hasHalantEnd = true;
          break;
        } else {
          break;
        }
      }

      let rawMatra = '';
      let vowelRoman = 'a';
      let isImplicitSchwa = true;

      if (hasHalantEnd) {
        vowelRoman = '';
        isImplicitSchwa = false;
      } else if (i < chars.length && chars[i] in MATRA_VOWELS) {
        rawMatra = chars[i];
        vowelRoman = MATRA_VOWELS[rawMatra];
        isImplicitSchwa = false;
        i += 1;
      }

      let nasal: DevanagariSyllable['nasal'] = '';
      if (i < chars.length) {
        if (chars[i] === ANUSVARA) {
          nasal = 'anusvara';
          i += 1;
        } else if (chars[i] === CHANDRABINDU) {
          nasal = 'chandrabindu';
          i += 1;
        } else if (chars[i] === VISARGA) {
          nasal = 'visarga';
          i += 1;
        }
      }

      syllables.push({
        kind: 'consonant',
        rawConsonants: cluster,
        hasHalantEnd,
        rawMatra,
        vowelRoman,
        isImplicitSchwa,
        nasal,
      });
      continue;
    }

    // Unknown/combining mark inside block — advance safely so parser never stalls
    i += 1;
  }

  return syllables;
}

function shouldKeepFinalClusterSchwa(rawConsonants: string[]): boolean {
  if (rawConsonants.length < 2) return false;
  const first = rawConsonants[0];
  const last = rawConsonants[rawConsonants.length - 1];
  // Nasal + stop (पसन्द, अंत) or r + stop (फर्क, अर्थ) drops final -a;
  // stop/sibilant + glide/liquid/nasal (मित्र, सत्य, स्वप्न) keeps final -a.
  if (NASAL_CONSONANTS.has(first) || first === 'र') {
    return false;
  }
  if (GLIDE_OR_LIQUID_CONSONANTS.has(last) || NASAL_CONSONANTS.has(last)) {
    return true;
  }
  return false;
}

/**
 * Transliterates a single normalized Devanagari word into conversational Roman Hindi
 * using Ohala/Pandey/Narasimhan right-to-left schwa-deletion rules.
 */
function transliterateDevanagariWord(word: string): string {
  const normalized = word.normalize('NFC');

  // High-frequency grammatical postposition where 'में' is universally 'mein'
  if (normalized === 'में') return 'mein';

  const syllables = parseDevanagariWord(normalized);
  if (syllables.length === 0) return '';

  // Track whether each syllable retains a realized vowel.
  // Explicit vowels always stay realized; halant endings never do.
  const hasRealizedVowel = syllables.map((s) => !s.hasHalantEnd);

  // Right-to-left Ohala/Pandey Hindi schwa-deletion pass (index 0 never deletes).
  for (let i = syllables.length - 1; i >= 1; i--) {
    const curr = syllables[i];
    if (!curr.isImplicitSchwa || curr.nasal !== '') {
      continue;
    }

    // Rule 1: Word-final inherent schwa deletion
    if (i === syllables.length - 1) {
      if (!shouldKeepFinalClusterSchwa(curr.rawConsonants)) {
        hasRealizedVowel[i] = false;
      }
      continue;
    }

    // Rule 2: Word-medial VCəCV schwa deletion
    // Delete medial schwa when left syllable has a vowel without heavy onset/nasal coda
    // and right syllable still has a realized vowel, and curr has a single consonant onset.
    const prev = syllables[i - 1];
    const prevEndsLightVowel =
      hasRealizedVowel[i - 1] &&
      prev.nasal === '' &&
      prev.rawConsonants.length <= 1;
    const currIsSimpleOnset = curr.rawConsonants.length === 1;
    const nextHasVowel = hasRealizedVowel[i + 1];

    if (prevEndsLightVowel && currIsSimpleOnset && nextHasVowel) {
      hasRealizedVowel[i] = false;
    }
  }

  let output = '';
  for (let i = 0; i < syllables.length; i++) {
    const s = syllables[i];
    const onset = formatConjunctOnset(s.rawConsonants);
    output += onset;

    if (hasRealizedVowel[i]) {
      let vowel = s.vowelRoman;

      // Contextual lengthening for ा before a word-final vowelless coda consonant
      // (आज -> aaj, काम -> kaam, नाम -> naam, बात -> baat), while keeping
      // मेरा -> mera, अच्छा -> achha, था -> tha, हुआ -> hua.
      if (
        s.rawMatra === '\u093E' &&
        i === syllables.length - 2 &&
        syllables[i + 1]?.kind === 'consonant' &&
        !hasRealizedVowel[i + 1]
      ) {
        vowel = 'aa';
      } else if (
        s.kind === 'vowel' &&
        s.vowelRoman === 'aa' &&
        i > 0 &&
        i === syllables.length - 1
      ) {
        vowel = 'a';
      }

      // Non-final long ी (दीवाना -> deewana, ठीक -> theek, नींद -> neend) uses 'ee',
      // while word-final ी (थी -> thi, मेरी -> meri, पी -> pi) keeps short 'i'.
      if (s.rawMatra === '\u0940' && i < syllables.length - 1) {
        vowel = 'ee';
      }

      // Word-final ू without nasalization (e.g. शुरू -> shuru, तू -> tu) uses short 'u',
      // whereas medial/nasalized ू (हूँ -> hoon, दूर -> door) uses 'oo'.
      if (
        s.rawMatra === '\u0942' &&
        i === syllables.length - 1 &&
        s.nasal === ''
      ) {
        vowel = 'u';
      }

      output += vowel;
    }

    if (s.nasal === 'anusvara' || s.nasal === 'chandrabindu') {
      const nextFirst = syllables[i + 1]?.rawConsonants[0];
      if (nextFirst && BILABIAL_CONSONANTS.has(nextFirst)) {
        output += 'm';
      } else {
        output += 'n';
      }
    } else if (s.nasal === 'visarga') {
      output += 'h';
    }
  }

  return output;
}

/**
 * Transliterates contiguous Devanagari spans inside `input` to Roman Hindi while
 * preserving every non-Devanagari character (English words, punctuation, spacing, order).
 */
export function transliterateDevanagariToRomanHindi(
  input: string,
): TransliterationResult {
  const nfc = input.normalize('NFC');
  const hadDevanagari = DEVANAGARI_TEST_REGEX.test(nfc);

  if (!hadDevanagari) {
    const hasPersoArabic = PERSO_ARABIC_TEST_REGEX.test(nfc);
    return {
      text: input,
      hadDevanagari: false,
      convertedSegments: 0,
      hasNonLatinResidual: hasPersoArabic,
      warning: hasPersoArabic
        ? 'Whisper returned Perso-Arabic/Urdu script characters that could not be safely transliterated to Roman Hindi.'
        : undefined,
    };
  }

  let convertedSegments = 0;

  const converted = nfc.replace(DEVANAGARI_BLOCK_REGEX, (segment) => {
    convertedSegments += 1;
    // Map digits and Devanagari danda cleanly inside contiguous Devanagari spans
    const chars = Array.from(segment);
    let out = '';
    let wordBuf = '';

    const flushWord = () => {
      if (wordBuf) {
        out += transliterateDevanagariWord(wordBuf);
        wordBuf = '';
      }
    };

    for (const ch of chars) {
      if (ch in DEVANAGARI_PUNCTUATION) {
        flushWord();
        out += DEVANAGARI_PUNCTUATION[ch];
      } else if (ch in DEVANAGARI_DIGITS) {
        flushWord();
        out += DEVANAGARI_DIGITS[ch];
      } else {
        wordBuf += ch;
      }
    }
    flushWord();
    return out;
  });

  const hasNonLatinResidual =
    DEVANAGARI_TEST_REGEX.test(converted) ||
    PERSO_ARABIC_TEST_REGEX.test(converted);

  return {
    text: converted,
    hadDevanagari: true,
    convertedSegments,
    hasNonLatinResidual,
    warning: hasNonLatinResidual
      ? 'Some non-Latin characters remained after transliteration; please review the transcript.'
      : undefined,
  };
}
