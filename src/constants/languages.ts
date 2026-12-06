export interface LanguageOption {
  code: string;
  label: string;
  nativeName: string;
  direction?: 'ltr' | 'rtl';
  sampleGreeting?: string;
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  {
    code: 'en-US',
    label: 'English',
    nativeName: 'English',
    sampleGreeting: 'Speak your thoughts freely.',
  },
  {
    code: 'te-IN',
    label: 'Telugu',
    nativeName: 'తెలుగు',
    sampleGreeting: 'మీ మనసులోని మాటలను స్వేచ్ఛగా చెప్పండి.',
  },
  {
    code: 'hi-IN',
    label: 'Hindi',
    nativeName: 'हिन्दी',
    sampleGreeting: 'अपने दिल की बात बेझिझक कहें।',
  },
  {
    code: 'ur-PK',
    label: 'Urdu',
    nativeName: 'اردو',
    direction: 'rtl',
    sampleGreeting: 'اپنے دل کی بات بے جھجھک کہیں۔',
  },
  {
    code: 'ur-IN',
    label: 'Urdu (India)',
    nativeName: 'اردو (بھارت)',
    direction: 'rtl',
  },
  {
    code: 'hi-Latn',
    label: 'Roman Hindi',
    nativeName: 'Hindi in Roman script',
    sampleGreeting: 'Aaj dil ki baat Roman Hindi mein likho ya bolo.',
  },
  {
    code: 'hinglish',
    label: 'Hinglish',
    nativeName: 'Roman Hindi + English',
    sampleGreeting: 'Aaj dil ki baat Hinglish mein bolo — Hindi and English together.',
  },
  {
    code: 'ta-IN',
    label: 'Tamil',
    nativeName: 'தமிழ்',
  },
  {
    code: 'bn-IN',
    label: 'Bengali',
    nativeName: 'বাংলা',
  },
  {
    code: 'mr-IN',
    label: 'Marathi',
    nativeName: 'मराठी',
  },
  {
    code: 'kn-IN',
    label: 'Kannada',
    nativeName: 'ಕನ್ನಡ',
  },
  {
    code: 'ml-IN',
    label: 'Malayalam',
    nativeName: 'മലയാളം',
  },
  {
    code: 'ar-SA',
    label: 'Arabic',
    nativeName: 'العربية',
    direction: 'rtl',
  },
  {
    code: 'es-ES',
    label: 'Spanish',
    nativeName: 'Español',
  },
  {
    code: 'fr-FR',
    label: 'French',
    nativeName: 'Français',
  },
  {
    code: 'de-DE',
    label: 'German',
    nativeName: 'Deutsch',
  },
  {
    code: 'ja-JP',
    label: 'Japanese',
    nativeName: '日本語',
  },
  {
    code: 'ko-KR',
    label: 'Korean',
    nativeName: '한국어',
  },
  {
    code: 'auto',
    label: 'Mixed / Auto-detect',
    nativeName: 'Multilingual (Fallback Whisper)',
  },
];

export function isRomanHindiLanguage(code?: string | null): boolean {
  return Boolean(code && code.trim().toLowerCase() === 'hi-latn');
}

export function isHinglishLanguage(code?: string | null): boolean {
  return Boolean(code && code.trim().toLowerCase() === 'hinglish');
}

export function isRomanScriptHindiMode(code?: string | null): boolean {
  return isRomanHindiLanguage(code) || isHinglishLanguage(code);
}

export function getLanguageOption(code?: string | null): LanguageOption {
  return (
    SUPPORTED_LANGUAGES.find((l) => l.code === code) ?? {
      code: code || 'en-US',
      label: code || 'English',
      nativeName: code || 'English',
    }
  );
}
