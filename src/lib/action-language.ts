type ActionLanguage = 'en' | 'hi' | 'gu';
const translations: Record<string, Record<Exclude<ActionLanguage, 'en'>, string>> = {
  'Adding Table...': { hi: 'टेबल जोड़ रहे हैं...', gu: 'ટેબલ ઉમેરી રહ્યા છીએ...' },
  'Logging In...': { hi: 'लॉग इन हो रहा है...', gu: 'લૉગ ઇન થઈ રહ્યું છે...' },
  'Creating Account...': { hi: 'खाता बना रहे हैं...', gu: 'ખાતું બનાવી રહ્યા છીએ...' },
  'Verifying...': { hi: 'सत्यापन हो रहा है...', gu: 'ચકાસણી થઈ રહી છે...' },
  'Sending Code...': { hi: 'कोड भेज रहे हैं...', gu: 'કોડ મોકલી રહ્યા છીએ...' },
  'Placing Order...': { hi: 'ऑर्डर दे रहे हैं...', gu: 'ઓર્ડર આપી રહ્યા છીએ...' },
  'Processing Payment...': { hi: 'भुगतान हो रहा है...', gu: 'ચુકવણી થઈ રહી છે...' },
  'Saving...': { hi: 'सहेज रहे हैं...', gu: 'સાચવી રહ્યા છીએ...' },
  'Deleting...': { hi: 'हटा रहे हैं...', gu: 'દૂર કરી રહ્યા છીએ...' },
  'Updating...': { hi: 'अपडेट हो रहा है...', gu: 'અપડેટ થઈ રહ્યું છે...' },
  'Table added successfully.': { hi: 'टेबल सफलतापूर्वक जोड़ी गई।', gu: 'ટેબલ સફળતાપૂર્વક ઉમેરાયું.' },
  'Order placed successfully.': { hi: 'ऑर्डर सफलतापूर्वक दिया गया।', gu: 'ઓર્ડર સફળતાપૂર્વક અપાયો.' },
  'Table is now available.': { hi: 'टेबल अब उपलब्ध है।', gu: 'ટેબલ હવે ઉપલબ્ધ છે.' },
  'Cancel': { hi: 'रद्द करें', gu: 'રદ કરો' },
  'Confirm': { hi: 'पुष्टि करें', gu: 'ખાતરી કરો' },
  'Dismiss notification': { hi: 'सूचना बंद करें', gu: 'સૂચના બંધ કરો' },
};
export function localizeActionText(text: string): string {
  const lang = typeof document === 'undefined' ? 'en' : document.documentElement.lang.split('-')[0];
  return (lang === 'hi' || lang === 'gu') ? translations[text]?.[lang] || text : text;
}
