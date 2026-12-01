// The words around the notice on FA-04 (titles, buttons, labels) in six languages (D-LANG). English is the source.
// hi, or, kn, bn, te are MACHINE-DRAFTED by the build agent, short plain sentences. NEEDS NATIVE REVIEW: nobody who reads these languages as a first
// language has checked them (OWNER-DEFAULTS.md, "Loop 3 phone"). The notice texts themselves come from the server (E126) and carry their own flag there.
import type { NoticeLang } from '@backend/shared/wire';

export interface ConsentWords {
  title: string; version: string; choose: string; langLabel: string; what: string; why: string; keptFor: string;
  agree: string; dontAgree: string; save: string; dontAgreeAny: string; notChosen: string; agreed: string; notAgreed: string;
  changeMind: string; questions: string; contact: string; itemFace: string; itemLoc: string; itemTrail: string; itemDocs: string; fallback: string; noAll: string;
  tally(agreed: number, total: number, no: number): string;
}

export const CONSENT_WORDS: Record<NoticeLang, ConsentWords> = {
  en: {
    title: 'Consent and notice', version: 'Version', choose: 'Choose for each item on its own. Nothing in an item is collected until you choose Agree for that item.',
    langLabel: 'Read this notice in', what: 'What', why: 'Why', keptFor: 'Kept for', agree: 'Agree', dontAgree: 'Do not agree', save: 'Save my choices', dontAgreeAny: 'Do not agree to any',
    notChosen: 'Not chosen', agreed: 'Agreed', notAgreed: 'Not agreed', changeMind: 'Change your mind later', questions: 'Questions or complaints', contact: 'Contact',
    itemFace: 'Face template', itemLoc: 'Location at check-in', itemTrail: 'Location during your shift', itemDocs: 'Identity documents',
    fallback: 'This language has no translation yet. The English text is shown.',
    noAll: 'Saying no to all is recorded too. You can still check in, but your supervisor reviews each check-in, and without identity documents your record cannot be approved.',
    tally: (a, t, n) => `${a} of ${t} agreed, ${n} not agreed`,
  },
  hi: {
    title: 'सहमति और सूचना', version: 'संस्करण', choose: 'हर चीज़ के लिए अलग से चुनें। जब तक आप उस चीज़ के लिए "हाँ, मैं सहमत हूँ" नहीं चुनते, उसके बारे में कुछ भी नहीं लिया जाता।',
    langLabel: 'यह सूचना इस भाषा में पढ़ें', what: 'क्या', why: 'क्यों', keptFor: 'कितने समय तक रखा जाएगा', agree: 'हाँ, मैं सहमत हूँ', dontAgree: 'मैं सहमत नहीं हूँ',
    save: 'मेरी पसंद सहेजें', dontAgreeAny: 'किसी के लिए सहमत नहीं', notChosen: 'चुना नहीं', agreed: 'सहमत', notAgreed: 'असहमत', changeMind: 'बाद में अपना मन बदलें',
    questions: 'सवाल या शिकायत', contact: 'संपर्क', itemFace: 'चेहरे का टेम्पलेट', itemLoc: 'चेक-इन पर लोकेशन', itemTrail: 'ड्यूटी के दौरान लोकेशन', itemDocs: 'पहचान के कागज़',
    fallback: 'इस भाषा का अनुवाद अभी नहीं है। अंग्रेज़ी पाठ दिखाया जा रहा है।',
    noAll: 'सबके लिए "नहीं" चुनना भी दर्ज होता है। आप फिर भी चेक-इन कर सकते हैं, पर आपका सुपरवाइज़र हर चेक-इन देखता है, और पहचान के कागज़ों के बिना आपका रिकॉर्ड मंज़ूर नहीं हो सकता।',
    tally: (a, t, n) => `${t} में से ${a} पर सहमत, ${n} पर असहमत`,
  },
  or: {
    title: 'ସମ୍ମତି ଏବଂ ସୂଚନା', version: 'ସଂସ୍କରଣ', choose: 'ପ୍ରତ୍ୟେକ ବିଷୟ ପାଇଁ ଅଲଗା ଭାବେ ବାଛନ୍ତୁ। ଆପଣ ସେହି ବିଷୟ ପାଇଁ "ରାଜି" ବାଛିବା ପର୍ଯ୍ୟନ୍ତ ତାହା ନିଆଯାଏ ନାହିଁ।',
    langLabel: 'ଏହି ସୂଚନା ଏହି ଭାଷାରେ ପଢ଼ନ୍ତୁ', what: 'କଣ', why: 'କାହିଁକି', keptFor: 'କେତେ ଦିନ ରଖାଯିବ', agree: 'ରାଜି', dontAgree: 'ରାଜି ନୁହେଁ',
    save: 'ମୋ ପସନ୍ଦ ସେଭ୍ କରନ୍ତୁ', dontAgreeAny: 'କୌଣସିଟିରେ ରାଜି ନୁହେଁ', notChosen: 'ବଛା ହୋଇନାହିଁ', agreed: 'ରାଜି', notAgreed: 'ରାଜି ନୁହେଁ', changeMind: 'ପରେ ମତ ବଦଳାନ୍ତୁ',
    questions: 'ପ୍ରଶ୍ନ କିମ୍ବା ଅଭିଯୋଗ', contact: 'ଯୋଗାଯୋଗ', itemFace: 'ମୁହଁର ଟେମ୍ପ୍ଲେଟ୍', itemLoc: 'ଚେକ୍-ଇନ୍ ବେଳେ ଲୋକେସନ୍', itemTrail: 'ଡ୍ୟୁଟି ସମୟରେ ଲୋକେସନ୍', itemDocs: 'ପରିଚୟ କାଗଜ',
    fallback: 'ଏହି ଭାଷାର ଅନୁବାଦ ଏପର୍ଯ୍ୟନ୍ତ ନାହିଁ। ଇଂରାଜୀ ପାଠ୍ୟ ଦେଖାଯାଉଛି।',
    noAll: 'ସବୁଥିରେ "ନା" ବାଛିବା ମଧ୍ୟ ଲେଖାଯାଏ। ଆପଣ ତଥାପି ଚେକ୍-ଇନ୍ କରିପାରିବେ, କିନ୍ତୁ ଆପଣଙ୍କ ସୁପରଭାଇଜର୍ ପ୍ରତ୍ୟେକ ଚେକ୍-ଇନ୍ ଦେଖନ୍ତି, ଏବଂ ପରିଚୟ କାଗଜ ବିନା ଆପଣଙ୍କ ରେକର୍ଡ ମଞ୍ଜୁର ହୋଇପାରିବ ନାହିଁ।',
    tally: (a, t, n) => `${t}ରୁ ${a}ଟିରେ ରାଜି, ${n}ଟିରେ ରାଜି ନୁହେଁ`,
  },
  kn: {
    title: 'ಒಪ್ಪಿಗೆ ಮತ್ತು ಸೂಚನೆ', version: 'ಆವೃತ್ತಿ', choose: 'ಪ್ರತಿಯೊಂದು ಅಂಶಕ್ಕೂ ಬೇರೆಬೇರೆಯಾಗಿ ಆರಿಸಿ. ನೀವು ಆ ಅಂಶಕ್ಕೆ "ಒಪ್ಪುತ್ತೇನೆ" ಆರಿಸುವವರೆಗೆ ಅದನ್ನು ಸಂಗ್ರಹಿಸುವುದಿಲ್ಲ.',
    langLabel: 'ಈ ಸೂಚನೆಯನ್ನು ಈ ಭಾಷೆಯಲ್ಲಿ ಓದಿ', what: 'ಏನು', why: 'ಏಕೆ', keptFor: 'ಎಷ್ಟು ಕಾಲ ಇಡಲಾಗುತ್ತದೆ', agree: 'ಒಪ್ಪುತ್ತೇನೆ', dontAgree: 'ಒಪ್ಪುವುದಿಲ್ಲ',
    save: 'ನನ್ನ ಆಯ್ಕೆಗಳನ್ನು ಉಳಿಸಿ', dontAgreeAny: 'ಯಾವುದಕ್ಕೂ ಒಪ್ಪುವುದಿಲ್ಲ', notChosen: 'ಆರಿಸಿಲ್ಲ', agreed: 'ಒಪ್ಪಿದ್ದೀರಿ', notAgreed: 'ಒಪ್ಪಿಲ್ಲ', changeMind: 'ನಂತರ ಮನಸ್ಸು ಬದಲಾಯಿಸಿ',
    questions: 'ಪ್ರಶ್ನೆ ಅಥವಾ ದೂರು', contact: 'ಸಂಪರ್ಕ', itemFace: 'ಮುಖದ ಟೆಂಪ್ಲೇಟ್', itemLoc: 'ಚೆಕ್-ಇನ್ ಸಮಯದ ಸ್ಥಳ', itemTrail: 'ಕರ್ತವ್ಯದ ಸಮಯದಲ್ಲಿ ಸ್ಥಳ', itemDocs: 'ಗುರುತಿನ ದಾಖಲೆಗಳು',
    fallback: 'ಈ ಭಾಷೆಯ ಅನುವಾದ ಇನ್ನೂ ಇಲ್ಲ. ಇಂಗ್ಲಿಷ್ ಪಠ್ಯವನ್ನು ತೋರಿಸಲಾಗಿದೆ.',
    noAll: 'ಎಲ್ಲದಕ್ಕೂ "ಇಲ್ಲ" ಎಂದು ಆರಿಸಿದರೂ ದಾಖಲಾಗುತ್ತದೆ. ನೀವು ಇನ್ನೂ ಚೆಕ್-ಇನ್ ಮಾಡಬಹುದು, ಆದರೆ ನಿಮ್ಮ ಮೇಲ್ವಿಚಾರಕರು ಪ್ರತಿ ಚೆಕ್-ಇನ್ ನೋಡುತ್ತಾರೆ, ಮತ್ತು ಗುರುತಿನ ದಾಖಲೆಗಳಿಲ್ಲದೆ ನಿಮ್ಮ ದಾಖಲೆಯನ್ನು ಅನುಮೋದಿಸಲಾಗುವುದಿಲ್ಲ.',
    tally: (a, t, n) => `${t}ರಲ್ಲಿ ${a} ಒಪ್ಪಿದ್ದೀರಿ, ${n} ಒಪ್ಪಿಲ್ಲ`,
  },
  bn: {
    title: 'সম্মতি ও বিজ্ঞপ্তি', version: 'সংস্করণ', choose: 'প্রতিটি বিষয়ের জন্য আলাদা করে বেছে নিন। আপনি সেই বিষয়ে "রাজি" না বাছা পর্যন্ত তা নেওয়া হয় না।',
    langLabel: 'এই বিজ্ঞপ্তি যে ভাষায় পড়বেন', what: 'কী', why: 'কেন', keptFor: 'কতদিন রাখা হবে', agree: 'রাজি', dontAgree: 'রাজি নই',
    save: 'আমার পছন্দ সেভ করুন', dontAgreeAny: 'কোনোটিতেই রাজি নই', notChosen: 'বাছা হয়নি', agreed: 'রাজি', notAgreed: 'রাজি নই', changeMind: 'পরে মত বদলান',
    questions: 'প্রশ্ন বা অভিযোগ', contact: 'যোগাযোগ', itemFace: 'মুখের টেমপ্লেট', itemLoc: 'চেক-ইনের সময় লোকেশন', itemTrail: 'ডিউটির সময় লোকেশন', itemDocs: 'পরিচয়ের কাগজ',
    fallback: 'এই ভাষার অনুবাদ এখনও নেই। ইংরেজি লেখা দেখানো হচ্ছে।',
    noAll: 'সবকিছুতে "না" বাছলেও তা লেখা হয়। আপনি তবুও চেক-ইন করতে পারবেন, কিন্তু আপনার সুপারভাইজার প্রতিটি চেক-ইন দেখেন, আর পরিচয়ের কাগজ ছাড়া আপনার রেকর্ড অনুমোদন হবে না।',
    tally: (a, t, n) => `${t}টির মধ্যে ${a}টিতে রাজি, ${n}টিতে রাজি নই`,
  },
  te: {
    title: 'సమ్మతి మరియు నోటీసు', version: 'వెర్షన్', choose: 'ప్రతి అంశానికి విడిగా ఎంచుకోండి. మీరు ఆ అంశానికి "సమ్మతిస్తున్నాను" ఎంచుకునే వరకు ఏదీ తీసుకోబడదు.',
    langLabel: 'ఈ నోటీసును ఈ భాషలో చదవండి', what: 'ఏమిటి', why: 'ఎందుకు', keptFor: 'ఎంతకాలం ఉంచుతారు', agree: 'సమ్మతిస్తున్నాను', dontAgree: 'సమ్మతించను',
    save: 'నా ఎంపికలను సేవ్ చేయండి', dontAgreeAny: 'దేనికీ సమ్మతించను', notChosen: 'ఎంచుకోలేదు', agreed: 'సమ్మతించారు', notAgreed: 'సమ్మతించలేదు', changeMind: 'తర్వాత మీ మనసు మార్చుకోండి',
    questions: 'ప్రశ్నలు లేదా ఫిర్యాదులు', contact: 'సంప్రదింపు', itemFace: 'ముఖ టెంప్లేట్', itemLoc: 'చెక్-ఇన్ సమయంలో లొకేషన్', itemTrail: 'డ్యూటీ సమయంలో లొకేషన్', itemDocs: 'గుర్తింపు పత్రాలు',
    fallback: 'ఈ భాషలో అనువాదం ఇంకా లేదు. ఇంగ్లీష్ పాఠం చూపబడుతోంది.',
    noAll: 'అన్నింటికీ "వద్దు" అని ఎంచుకున్నా అది నమోదు అవుతుంది. మీరు ఇంకా చెక్-ఇన్ చేయవచ్చు, కానీ మీ సూపర్‌వైజర్ ప్రతి చెక్-ఇన్‌ను చూస్తారు, మరియు గుర్తింపు పత్రాలు లేకుండా మీ రికార్డు ఆమోదం పొందదు.',
    tally: (a, t, n) => `${t}లో ${a} సమ్మతించారు, ${n} సమ్మతించలేదు`,
  },
};
