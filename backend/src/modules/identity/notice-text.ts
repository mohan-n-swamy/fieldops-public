// The consent notice texts in six languages (D-LANG, Mohan 2026-11-12): English, Hindi, Odia, Kannada, Bengali, Telugu. The same text at the same version in every language.
// The English is the source. The five others are MACHINE-DRAFTED by the build agent in plain, short sentences a field worker can read, and every one is marked needs_native_review
// (a column on consent_notice, not shown to the worker, and a line in OWNER-DEFAULTS.md). Nobody who reads these languages as a first language has checked them yet.
// The grievance contact is a pointer to the app, not a person: the real contact is the owner's to give (OWNER-DEFAULTS.md).
// The location notice (purpose 4) carries the D-LOC lines: continuous while on shift, paused on a break, stops at check-out, who can see it, how long it is kept, how to stop it, and what stopping means.
import { CONSENT_PURPOSE as P } from '../../shared/state-codes';

export const NOTICE_LANGS = ['en', 'hi', 'or', 'kn', 'bn', 'te'] as const;
export type NoticeLang = (typeof NOTICE_LANGS)[number];
export interface NoticeText { body_text: string; data_items: string[]; retention_statement: string; withdrawal_method: string; grievance_contact: string }

type Words = { b1: string; b2: string; b3: string; b4: string; b5: string; b6: string; pan: string; bank: string; names: string; facePhoto: string; faceTemplate: string;
  locPunch: string; locShift: string; photo: string; panPhoto: string; passbookPhoto: string; phone: string; workMsgs: string; retGen: string; retLoc: string; wdGen: string; wdLoc: string; grv: string };

const W: Record<NoticeLang, Words> = {
  en: {
    b1: 'We use your PAN and your bank account to check who you are and to send your salary. A person in the office checks them against your papers.',
    b2: 'When you check in, we take a photo of your face and compare it with the photo you gave when you joined. This shows that the person at work is you.',
    b3: 'When you check in, start a break, end a break and check out, we record where your phone is. This shows that you are at your post.',
    b4: 'While you are on shift, we record where your phone is, again and again. It starts when you check in. It pauses while you are on a break. It stops when you check out. Your supervisor, your ops head and the owner can see it. We use it to know that you are safe and at work.',
    b5: 'We keep photos of your papers (your photo, PAN card, bank passbook) so that we can check them and keep your record.',
    b6: 'We send messages to your phone about your work, such as your shift and your attendance.',
    pan: 'PAN number', bank: 'bank account number and IFSC', names: 'name on the PAN and on the bank account', facePhoto: 'face photo at check-in', faceTemplate: 'face template',
    locPunch: 'location at check-in, break and check-out', locShift: 'location again and again while you are on shift', photo: 'your photo', panPhoto: 'photo of PAN card', passbookPhoto: 'photo of bank passbook',
    phone: 'phone number', workMsgs: 'messages about your work',
    retGen: 'We keep it for the number of days your company sets, then we delete it. Your supervisor can tell you the number.',
    retLoc: 'We keep your location for at most 90 days (your company may set fewer), then we delete it. If you ask us to erase it, we delete it sooner.',
    wdGen: 'To stop this at any time, tell your supervisor or open Privacy in the app.',
    wdLoc: 'To stop this at any time, tell your supervisor or open Privacy in the app. If you stop it, we stop recording your location from then on. You can still check in and work. Your supervisor will see that location is off.',
    grv: 'Your supervisor, or the grievance contact your company shows in the app.',
  },
  hi: {
    b1: 'हम आपका पैन और बैंक खाता यह जाँचने के लिए रखते हैं कि आप कौन हैं, और आपका वेतन भेजने के लिए। दफ्तर का एक व्यक्ति इन्हें आपके कागज़ों से मिलाकर देखता है।',
    b2: 'चेक-इन करते समय हम आपके चेहरे की फोटो लेते हैं और उसे नौकरी में आते समय दी गई फोटो से मिलाते हैं। इससे पता चलता है कि काम पर आप ही हैं।',
    b3: 'चेक-इन, ब्रेक शुरू, ब्रेक खत्म और चेक-आउट के समय हम दर्ज करते हैं कि आपका फोन कहाँ है। इससे पता चलता है कि आप अपनी जगह पर हैं।',
    b4: 'ड्यूटी के दौरान हम बार-बार दर्ज करते हैं कि आपका फोन कहाँ है। यह चेक-इन से शुरू होता है। ब्रेक में रुक जाता है। चेक-आउट पर बंद हो जाता है। इसे आपके सुपरवाइज़र, ऑप्स हेड और मालिक देख सकते हैं। हम इसका उपयोग यह जानने के लिए करते हैं कि आप सुरक्षित हैं और काम पर हैं।',
    b5: 'हम आपके कागज़ों की फोटो (आपकी फोटो, पैन कार्ड, बैंक पासबुक) रखते हैं, ताकि उन्हें जाँच सकें और आपका रिकॉर्ड रख सकें।',
    b6: 'हम आपके फोन पर आपके काम के बारे में संदेश भेजते हैं, जैसे आपकी शिफ्ट और हाज़िरी।',
    pan: 'पैन नंबर', bank: 'बैंक खाता नंबर और आईएफएससी', names: 'पैन और बैंक खाते पर लिखा नाम', facePhoto: 'चेक-इन पर चेहरे की फोटो', faceTemplate: 'चेहरे का टेम्पलेट',
    locPunch: 'चेक-इन, ब्रेक और चेक-आउट पर लोकेशन', locShift: 'ड्यूटी के दौरान बार-बार लोकेशन', photo: 'आपकी फोटो', panPhoto: 'पैन कार्ड की फोटो', passbookPhoto: 'बैंक पासबुक की फोटो',
    phone: 'फोन नंबर', workMsgs: 'काम के बारे में संदेश',
    retGen: 'हम इसे उतने दिन रखते हैं जितने दिन आपकी कंपनी तय करती है, फिर मिटा देते हैं। संख्या आपका सुपरवाइज़र बता सकता है।',
    retLoc: 'हम आपकी लोकेशन अधिकतम 90 दिन रखते हैं (आपकी कंपनी इससे कम भी तय कर सकती है), फिर मिटा देते हैं। आप कहें तो हम इसे पहले भी मिटा देते हैं।',
    wdGen: 'इसे कभी भी रोकने के लिए अपने सुपरवाइज़र को बताएँ, या ऐप में प्राइवेसी खोलें।',
    wdLoc: 'इसे कभी भी रोकने के लिए अपने सुपरवाइज़र को बताएँ, या ऐप में प्राइवेसी खोलें। रोकने पर हम उसके बाद आपकी लोकेशन दर्ज नहीं करेंगे। आप फिर भी चेक-इन करके काम कर सकते हैं। आपके सुपरवाइज़र को दिखेगा कि लोकेशन बंद है।',
    grv: 'आपका सुपरवाइज़र, या वह शिकायत संपर्क जो आपकी कंपनी ऐप में दिखाती है।',
  },
  or: {
    b1: 'ଆପଣ କିଏ ତାହା ଯାଞ୍ଚ କରିବା ଏବଂ ଆପଣଙ୍କ ଦରମା ପଠାଇବା ପାଇଁ ଆମେ ଆପଣଙ୍କ ପ୍ୟାନ୍ ଏବଂ ବ୍ୟାଙ୍କ ଖାତା ରଖୁ। ଅଫିସର ଜଣେ ବ୍ୟକ୍ତି ଏଗୁଡ଼ିକୁ ଆପଣଙ୍କ କାଗଜ ସହ ମିଶାଇ ଦେଖନ୍ତି।',
    b2: 'ଚେକ୍-ଇନ୍ ବେଳେ ଆମେ ଆପଣଙ୍କ ମୁହଁର ଫଟୋ ନେଉ ଏବଂ ଚାକିରିରେ ଯୋଗ ଦେବା ବେଳେ ଦେଇଥିବା ଫଟୋ ସହ ମିଶାଇ ଦେଖୁ। ଏହା ଦ୍ୱାରା ଜଣାପଡ଼େ କାମରେ ଆପଣ ହିଁ ଅଛନ୍ତି।',
    b3: 'ଚେକ୍-ଇନ୍, ବ୍ରେକ୍ ଆରମ୍ଭ, ବ୍ରେକ୍ ଶେଷ ଏବଂ ଚେକ୍-ଆଉଟ୍ ବେଳେ ଆମେ ଆପଣଙ୍କ ଫୋନ୍ କେଉଁଠି ଅଛି ତାହା ଲେଖି ରଖୁ। ଏହା ଦ୍ୱାରା ଜଣାପଡ଼େ ଆପଣ ନିଜ ସ୍ଥାନରେ ଅଛନ୍ତି।',
    b4: 'ଡ୍ୟୁଟି ସମୟରେ ଆମେ ବାରମ୍ବାର ଆପଣଙ୍କ ଫୋନ୍ କେଉଁଠି ଅଛି ତାହା ଲେଖି ରଖୁ। ଏହା ଚେକ୍-ଇନ୍ ରୁ ଆରମ୍ଭ ହୁଏ। ବ୍ରେକ୍ ବେଳେ ବନ୍ଦ ରହେ। ଚେକ୍-ଆଉଟ୍ ବେଳେ ଶେଷ ହୁଏ। ଆପଣଙ୍କ ସୁପରଭାଇଜର୍, ଅପ୍ସ ହେଡ୍ ଏବଂ ମାଲିକ ଏହା ଦେଖିପାରିବେ। ଆପଣ ସୁରକ୍ଷିତ ଏବଂ କାମରେ ଅଛନ୍ତି କି ନାହିଁ ଜାଣିବା ପାଇଁ ଆମେ ଏହା ବ୍ୟବହାର କରୁ।',
    b5: 'ଆପଣଙ୍କ କାଗଜର ଫଟୋ (ଆପଣଙ୍କ ଫଟୋ, ପ୍ୟାନ୍ କାର୍ଡ, ବ୍ୟାଙ୍କ ପାସ୍‌ବୁକ୍) ଆମେ ରଖୁ, ଯେପରି ସେଗୁଡ଼ିକୁ ଯାଞ୍ଚ କରିପାରିବୁ ଏବଂ ଆପଣଙ୍କ ରେକର୍ଡ ରଖିପାରିବୁ।',
    b6: 'ଆପଣଙ୍କ କାମ ବିଷୟରେ, ଯେପରି ଆପଣଙ୍କ ସିଫ୍ଟ ଓ ହାଜିରା, ଆମେ ଆପଣଙ୍କ ଫୋନ୍‌କୁ ମେସେଜ୍ ପଠାଉ।',
    pan: 'ପ୍ୟାନ୍ ନମ୍ବର', bank: 'ବ୍ୟାଙ୍କ ଖାତା ନମ୍ବର ଏବଂ ଆଇଏଫ୍‌ଏସ୍‌ସି', names: 'ପ୍ୟାନ୍ ଏବଂ ବ୍ୟାଙ୍କ ଖାତାରେ ଥିବା ନାମ', facePhoto: 'ଚେକ୍-ଇନ୍ ବେଳେ ମୁହଁର ଫଟୋ', faceTemplate: 'ମୁହଁର ଟେମ୍ପଲେଟ୍',
    locPunch: 'ଚେକ୍-ଇନ୍, ବ୍ରେକ୍ ଓ ଚେକ୍-ଆଉଟ୍ ବେଳେ ଲୋକେସନ୍', locShift: 'ଡ୍ୟୁଟି ସମୟରେ ବାରମ୍ବାର ଲୋକେସନ୍', photo: 'ଆପଣଙ୍କ ଫଟୋ', panPhoto: 'ପ୍ୟାନ୍ କାର୍ଡର ଫଟୋ', passbookPhoto: 'ବ୍ୟାଙ୍କ ପାସ୍‌ବୁକ୍‌ର ଫଟୋ',
    phone: 'ଫୋନ୍ ନମ୍ବର', workMsgs: 'କାମ ବିଷୟରେ ମେସେଜ୍',
    retGen: "ଆପଣଙ୍କ କମ୍ପାନୀ ଯେତେ ଦିନ ଠିକ୍ କରେ ସେତେ ଦିନ ଆମେ ଏହାକୁ ରଖୁ, ତା'ପରେ ଲିଭାଇ ଦେଉ। ସଂଖ୍ୟାଟି ଆପଣଙ୍କ ସୁପରଭାଇଜର୍ କହିପାରିବେ।",
    retLoc: "ଆମେ ଆପଣଙ୍କ ଲୋକେସନ୍ ସର୍ବାଧିକ 90 ଦିନ ରଖୁ (ଆପଣଙ୍କ କମ୍ପାନୀ ଏହାଠାରୁ କମ୍ ଠିକ୍ କରିପାରେ), ତା'ପରେ ଲିଭାଇ ଦେଉ। ଆପଣ କହିଲେ ଆମେ ତାକୁ ଆଗରୁ ମଧ୍ୟ ଲିଭାଇ ଦେଉ।",
    wdGen: 'ଏହାକୁ ଯେକୌଣସି ସମୟରେ ବନ୍ଦ କରିବାକୁ ଆପଣଙ୍କ ସୁପରଭାଇଜର୍‌ଙ୍କୁ କୁହନ୍ତୁ, କିମ୍ବା ଆପ୍‌ରେ ପ୍ରାଇଭେସି ଖୋଲନ୍ତୁ।',
    wdLoc: 'ଏହାକୁ ଯେକୌଣସି ସମୟରେ ବନ୍ଦ କରିବାକୁ ଆପଣଙ୍କ ସୁପରଭାଇଜର୍‌ଙ୍କୁ କୁହନ୍ତୁ, କିମ୍ବା ଆପ୍‌ରେ ପ୍ରାଇଭେସି ଖୋଲନ୍ତୁ। ବନ୍ଦ କଲେ ସେହି ସମୟ ପରଠୁ ଆମେ ଆପଣଙ୍କ ଲୋକେସନ୍ ଲେଖିବୁ ନାହିଁ। ଆପଣ ତଥାପି ଚେକ୍-ଇନ୍ କରି କାମ କରିପାରିବେ। ଲୋକେସନ୍ ବନ୍ଦ ଅଛି ବୋଲି ଆପଣଙ୍କ ସୁପରଭାଇଜର୍ ଦେଖିବେ।',
    grv: 'ଆପଣଙ୍କ ସୁପରଭାଇଜର୍, କିମ୍ବା ଆପଣଙ୍କ କମ୍ପାନୀ ଆପ୍‌ରେ ଦେଖାଉଥିବା ଅଭିଯୋଗ ସମ୍ପର୍କ।',
  },
  kn: {
    b1: 'ನೀವು ಯಾರು ಎಂದು ಪರಿಶೀಲಿಸಲು ಮತ್ತು ನಿಮ್ಮ ಸಂಬಳ ಕಳುಹಿಸಲು ನಾವು ನಿಮ್ಮ ಪ್ಯಾನ್ ಮತ್ತು ಬ್ಯಾಂಕ್ ಖಾತೆಯನ್ನು ಇಟ್ಟುಕೊಳ್ಳುತ್ತೇವೆ. ಕಚೇರಿಯ ಒಬ್ಬ ವ್ಯಕ್ತಿ ಇವುಗಳನ್ನು ನಿಮ್ಮ ದಾಖಲೆಗಳೊಂದಿಗೆ ಹೋಲಿಸಿ ನೋಡುತ್ತಾರೆ.',
    b2: 'ಚೆಕ್-ಇನ್ ಮಾಡುವಾಗ ನಾವು ನಿಮ್ಮ ಮುಖದ ಫೋಟೋ ತೆಗೆದು, ಕೆಲಸಕ್ಕೆ ಸೇರುವಾಗ ನೀವು ಕೊಟ್ಟ ಫೋಟೋದೊಂದಿಗೆ ಹೋಲಿಸುತ್ತೇವೆ. ಕೆಲಸದಲ್ಲಿ ಇರುವುದು ನೀವೇ ಎಂದು ಇದು ತೋರಿಸುತ್ತದೆ.',
    b3: 'ಚೆಕ್-ಇನ್, ಬ್ರೇಕ್ ಶುರು, ಬ್ರೇಕ್ ಮುಗಿತ ಮತ್ತು ಚೆಕ್-ಔಟ್ ಸಮಯದಲ್ಲಿ ನಿಮ್ಮ ಫೋನ್ ಎಲ್ಲಿದೆ ಎಂದು ನಾವು ದಾಖಲಿಸುತ್ತೇವೆ. ನೀವು ನಿಮ್ಮ ಜಾಗದಲ್ಲಿ ಇದ್ದೀರಿ ಎಂದು ಇದು ತೋರಿಸುತ್ತದೆ.',
    b4: 'ಡ್ಯೂಟಿ ಸಮಯದಲ್ಲಿ ನಿಮ್ಮ ಫೋನ್ ಎಲ್ಲಿದೆ ಎಂದು ನಾವು ಪದೇ ಪದೇ ದಾಖಲಿಸುತ್ತೇವೆ. ಇದು ಚೆಕ್-ಇನ್‌ನಿಂದ ಶುರುವಾಗುತ್ತದೆ. ಬ್ರೇಕ್‌ನಲ್ಲಿ ನಿಲ್ಲುತ್ತದೆ. ಚೆಕ್-ಔಟ್‌ನಲ್ಲಿ ಮುಗಿಯುತ್ತದೆ. ನಿಮ್ಮ ಸೂಪರ್‌ವೈಸರ್, ಆಪ್ಸ್ ಹೆಡ್ ಮತ್ತು ಮಾಲೀಕರು ಇದನ್ನು ನೋಡಬಹುದು. ನೀವು ಸುರಕ್ಷಿತವಾಗಿ ಕೆಲಸದಲ್ಲಿ ಇದ್ದೀರಿ ಎಂದು ತಿಳಿಯಲು ನಾವು ಇದನ್ನು ಬಳಸುತ್ತೇವೆ.',
    b5: 'ನಿಮ್ಮ ದಾಖಲೆಗಳ ಫೋಟೋಗಳನ್ನು (ನಿಮ್ಮ ಫೋಟೋ, ಪ್ಯಾನ್ ಕಾರ್ಡ್, ಬ್ಯಾಂಕ್ ಪಾಸ್‌ಬುಕ್) ನಾವು ಇಟ್ಟುಕೊಳ್ಳುತ್ತೇವೆ, ಅವುಗಳನ್ನು ಪರಿಶೀಲಿಸಲು ಮತ್ತು ನಿಮ್ಮ ದಾಖಲೆ ಇಡಲು.',
    b6: 'ನಿಮ್ಮ ಕೆಲಸದ ಬಗ್ಗೆ, ಅಂದರೆ ನಿಮ್ಮ ಶಿಫ್ಟ್ ಮತ್ತು ಹಾಜರಾತಿಯ ಬಗ್ಗೆ, ನಾವು ನಿಮ್ಮ ಫೋನ್‌ಗೆ ಸಂದೇಶಗಳನ್ನು ಕಳುಹಿಸುತ್ತೇವೆ.',
    pan: 'ಪ್ಯಾನ್ ಸಂಖ್ಯೆ', bank: 'ಬ್ಯಾಂಕ್ ಖಾತೆ ಸಂಖ್ಯೆ ಮತ್ತು ಐಎಫ್‌ಎಸ್‌ಸಿ', names: 'ಪ್ಯಾನ್ ಮತ್ತು ಬ್ಯಾಂಕ್ ಖಾತೆಯಲ್ಲಿರುವ ಹೆಸರು', facePhoto: 'ಚೆಕ್-ಇನ್ ಸಮಯದಲ್ಲಿ ಮುಖದ ಫೋಟೋ', faceTemplate: 'ಮುಖದ ಟೆಂಪ್ಲೇಟ್',
    locPunch: 'ಚೆಕ್-ಇನ್, ಬ್ರೇಕ್ ಮತ್ತು ಚೆಕ್-ಔಟ್ ಸಮಯದ ಸ್ಥಳ', locShift: 'ಡ್ಯೂಟಿ ಸಮಯದಲ್ಲಿ ಪದೇ ಪದೇ ಸ್ಥಳ', photo: 'ನಿಮ್ಮ ಫೋಟೋ', panPhoto: 'ಪ್ಯಾನ್ ಕಾರ್ಡ್ ಫೋಟೋ', passbookPhoto: 'ಬ್ಯಾಂಕ್ ಪಾಸ್‌ಬುಕ್ ಫೋಟೋ',
    phone: 'ಫೋನ್ ಸಂಖ್ಯೆ', workMsgs: 'ಕೆಲಸದ ಬಗ್ಗೆ ಸಂದೇಶಗಳು',
    retGen: 'ನಿಮ್ಮ ಕಂಪನಿ ನಿರ್ಧರಿಸಿದ ಅಷ್ಟು ದಿನ ನಾವು ಇದನ್ನು ಇಟ್ಟುಕೊಳ್ಳುತ್ತೇವೆ, ನಂತರ ಅಳಿಸುತ್ತೇವೆ. ಸಂಖ್ಯೆಯನ್ನು ನಿಮ್ಮ ಸೂಪರ್‌ವೈಸರ್ ಹೇಳಬಹುದು.',
    retLoc: 'ನಾವು ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಗರಿಷ್ಠ 90 ದಿನ ಇಟ್ಟುಕೊಳ್ಳುತ್ತೇವೆ (ನಿಮ್ಮ ಕಂಪನಿ ಇದಕ್ಕಿಂತ ಕಡಿಮೆ ನಿಗದಿ ಮಾಡಬಹುದು), ನಂತರ ಅಳಿಸುತ್ತೇವೆ. ನೀವು ಕೇಳಿದರೆ ಅದಕ್ಕೂ ಮೊದಲೇ ಅಳಿಸುತ್ತೇವೆ.',
    wdGen: 'ಇದನ್ನು ಯಾವಾಗ ಬೇಕಾದರೂ ನಿಲ್ಲಿಸಲು ನಿಮ್ಮ ಸೂಪರ್‌ವೈಸರ್‌ಗೆ ಹೇಳಿ, ಅಥವಾ ಆಪ್‌ನಲ್ಲಿ ಪ್ರೈವಸಿ ತೆರೆಯಿರಿ.',
    wdLoc: 'ಇದನ್ನು ಯಾವಾಗ ಬೇಕಾದರೂ ನಿಲ್ಲಿಸಲು ನಿಮ್ಮ ಸೂಪರ್‌ವೈಸರ್‌ಗೆ ಹೇಳಿ, ಅಥವಾ ಆಪ್‌ನಲ್ಲಿ ಪ್ರೈವಸಿ ತೆರೆಯಿರಿ. ನಿಲ್ಲಿಸಿದರೆ ಅಂದಿನಿಂದ ನಾವು ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ದಾಖಲಿಸುವುದಿಲ್ಲ. ನೀವು ಈಗಲೂ ಚೆಕ್-ಇನ್ ಮಾಡಿ ಕೆಲಸ ಮಾಡಬಹುದು. ಸ್ಥಳ ಆಫ್ ಆಗಿದೆ ಎಂದು ನಿಮ್ಮ ಸೂಪರ್‌ವೈಸರ್‌ಗೆ ಕಾಣುತ್ತದೆ.',
    grv: 'ನಿಮ್ಮ ಸೂಪರ್‌ವೈಸರ್, ಅಥವಾ ನಿಮ್ಮ ಕಂಪನಿ ಆಪ್‌ನಲ್ಲಿ ತೋರಿಸುವ ದೂರು ಸಂಪರ್ಕ.',
  },
  bn: {
    b1: 'আপনি কে তা যাচাই করতে এবং আপনার বেতন পাঠাতে আমরা আপনার প্যান ও ব্যাঙ্ক অ্যাকাউন্ট রাখি। অফিসের একজন মানুষ এগুলো আপনার কাগজের সঙ্গে মিলিয়ে দেখেন।',
    b2: 'চেক-ইনের সময় আমরা আপনার মুখের ছবি তুলি এবং চাকরিতে ঢোকার সময় দেওয়া ছবির সঙ্গে মিলিয়ে দেখি। এতে বোঝা যায় কাজে আপনিই আছেন।',
    b3: 'চেক-ইন, বিরতি শুরু, বিরতি শেষ এবং চেক-আউটের সময় আপনার ফোন কোথায় আছে তা আমরা লিখে রাখি। এতে বোঝা যায় আপনি নিজের জায়গায় আছেন।',
    b4: 'ডিউটির সময় আমরা বারবার লিখে রাখি আপনার ফোন কোথায় আছে। এটা চেক-ইন থেকে শুরু হয়। বিরতির সময় থেমে থাকে। চেক-আউটে বন্ধ হয়। আপনার সুপারভাইজার, অপস হেড এবং মালিক এটা দেখতে পারেন। আপনি নিরাপদে কাজে আছেন কি না জানতে আমরা এটা ব্যবহার করি।',
    b5: 'আপনার কাগজের ছবি (আপনার ছবি, প্যান কার্ড, ব্যাঙ্কের পাসবই) আমরা রাখি, যাতে সেগুলো যাচাই করতে পারি এবং আপনার রেকর্ড রাখতে পারি।',
    b6: 'আপনার কাজ নিয়ে, যেমন শিফট ও হাজিরা নিয়ে, আমরা আপনার ফোনে বার্তা পাঠাই।',
    pan: 'প্যান নম্বর', bank: 'ব্যাঙ্ক অ্যাকাউন্ট নম্বর ও আইএফএসসি', names: 'প্যান ও ব্যাঙ্ক অ্যাকাউন্টে লেখা নাম', facePhoto: 'চেক-ইনের সময় মুখের ছবি', faceTemplate: 'মুখের টেমপ্লেট',
    locPunch: 'চেক-ইন, বিরতি ও চেক-আউটের সময় লোকেশন', locShift: 'ডিউটির সময় বারবার লোকেশন', photo: 'আপনার ছবি', panPhoto: 'প্যান কার্ডের ছবি', passbookPhoto: 'ব্যাঙ্কের পাসবইয়ের ছবি',
    phone: 'ফোন নম্বর', workMsgs: 'কাজ নিয়ে বার্তা',
    retGen: 'আপনার কোম্পানি যত দিন ঠিক করে তত দিন আমরা এটা রাখি, তারপর মুছে দিই। সংখ্যাটা আপনার সুপারভাইজার বলতে পারবেন।',
    retLoc: 'আমরা আপনার লোকেশন সর্বোচ্চ 90 দিন রাখি (আপনার কোম্পানি এর কম ঠিক করতে পারে), তারপর মুছে দিই। আপনি চাইলে তার আগেও মুছে দিই।',
    wdGen: 'এটা যেকোনো সময় বন্ধ করতে আপনার সুপারভাইজারকে বলুন, অথবা অ্যাপে প্রাইভেসি খুলুন।',
    wdLoc: 'এটা যেকোনো সময় বন্ধ করতে আপনার সুপারভাইজারকে বলুন, অথবা অ্যাপে প্রাইভেসি খুলুন। বন্ধ করলে তার পর থেকে আমরা আপনার লোকেশন লিখব না। আপনি তবুও চেক-ইন করে কাজ করতে পারবেন। লোকেশন বন্ধ আছে তা আপনার সুপারভাইজার দেখতে পাবেন।',
    grv: 'আপনার সুপারভাইজার, অথবা আপনার কোম্পানি অ্যাপে যে অভিযোগের যোগাযোগ দেখায়।',
  },
  te: {
    b1: 'మీరు ఎవరో తనిఖీ చేయడానికి మరియు మీ జీతం పంపడానికి మేము మీ పాన్ మరియు బ్యాంక్ ఖాతాను ఉంచుకుంటాము. ఆఫీసులో ఒక వ్యక్తి వాటిని మీ పత్రాలతో సరిపోల్చి చూస్తారు.',
    b2: 'చెక్-ఇన్ చేసినప్పుడు మేము మీ ముఖం ఫోటో తీసి, ఉద్యోగంలో చేరినప్పుడు మీరు ఇచ్చిన ఫోటోతో సరిపోల్చుతాము. పనిలో ఉన్నది మీరే అని దీని వల్ల తెలుస్తుంది.',
    b3: 'చెక్-ఇన్, బ్రేక్ మొదలు, బ్రేక్ ముగింపు, చెక్-అవుట్ సమయాల్లో మీ ఫోన్ ఎక్కడ ఉందో మేము నమోదు చేస్తాము. మీరు మీ చోటే ఉన్నారని దీని వల్ల తెలుస్తుంది.',
    b4: 'డ్యూటీ సమయంలో మీ ఫోన్ ఎక్కడ ఉందో మేము మళ్లీ మళ్లీ నమోదు చేస్తాము. ఇది చెక్-ఇన్ నుండి మొదలవుతుంది. బ్రేక్ సమయంలో ఆగుతుంది. చెక్-అవుట్ వద్ద ఆగిపోతుంది. మీ సూపర్‌వైజర్, ఆప్స్ హెడ్, యజమాని దీన్ని చూడగలరు. మీరు సురక్షితంగా పనిలో ఉన్నారని తెలుసుకోవడానికి మేము దీన్ని వాడతాము.',
    b5: 'మీ పత్రాల ఫోటోలను (మీ ఫోటో, పాన్ కార్డ్, బ్యాంక్ పాస్‌బుక్) మేము ఉంచుకుంటాము, వాటిని తనిఖీ చేయడానికి మరియు మీ రికార్డు ఉంచడానికి.',
    b6: 'మీ పని గురించి, అంటే మీ షిఫ్ట్ మరియు హాజరు గురించి, మేము మీ ఫోన్‌కు సందేశాలు పంపుతాము.',
    pan: 'పాన్ నంబర్', bank: 'బ్యాంక్ ఖాతా నంబర్ మరియు ఐఎఫ్‌ఎస్‌సి', names: 'పాన్ మరియు బ్యాంక్ ఖాతాలో ఉన్న పేరు', facePhoto: 'చెక్-ఇన్ సమయంలో ముఖం ఫోటో', faceTemplate: 'ముఖం టెంప్లేట్',
    locPunch: 'చెక్-ఇన్, బ్రేక్, చెక్-అవుట్ సమయంలో లొకేషన్', locShift: 'డ్యూటీ సమయంలో మళ్లీ మళ్లీ లొకేషన్', photo: 'మీ ఫోటో', panPhoto: 'పాన్ కార్డ్ ఫోటో', passbookPhoto: 'బ్యాంక్ పాస్‌బుక్ ఫోటో',
    phone: 'ఫోన్ నంబర్', workMsgs: 'పని గురించి సందేశాలు',
    retGen: 'మీ కంపెనీ నిర్ణయించిన అన్ని రోజులు మేము దీన్ని ఉంచుకుంటాము, తర్వాత తొలగిస్తాము. ఆ సంఖ్యను మీ సూపర్‌వైజర్ చెప్పగలరు.',
    retLoc: 'మేము మీ లొకేషన్‌ను గరిష్ఠంగా 90 రోజులు ఉంచుకుంటాము (మీ కంపెనీ దీని కంటే తక్కువ నిర్ణయించవచ్చు), తర్వాత తొలగిస్తాము. మీరు అడిగితే అంతకంటే ముందే తొలగిస్తాము.',
    wdGen: 'దీన్ని ఎప్పుడైనా ఆపడానికి మీ సూపర్‌వైజర్‌కు చెప్పండి, లేదా యాప్‌లో ప్రైవసీ తెరవండి.',
    wdLoc: 'దీన్ని ఎప్పుడైనా ఆపడానికి మీ సూపర్‌వైజర్‌కు చెప్పండి, లేదా యాప్‌లో ప్రైవసీ తెరవండి. ఆపితే ఆ తర్వాత నుండి మేము మీ లొకేషన్‌ను నమోదు చేయము. మీరు ఇంకా చెక్-ఇన్ చేసి పని చేయవచ్చు. లొకేషన్ ఆఫ్‌లో ఉందని మీ సూపర్‌వైజర్‌కు కనిపిస్తుంది.',
    grv: 'మీ సూపర్‌వైజర్, లేదా మీ కంపెనీ యాప్‌లో చూపించే ఫిర్యాదు సంప్రదింపు.',
  },
};

/** The text of one purpose in one language. Same purposes as CONSENT_PURPOSE. */
export function noticeText(purpose: number, lang: NoticeLang): NoticeText {
  const w = W[lang];
  switch (purpose) {
    case P.identity_check: return { body_text: w.b1, data_items: [w.pan, w.bank, w.names], retention_statement: w.retGen, withdrawal_method: w.wdGen, grievance_contact: w.grv };
    case P.face_match: return { body_text: w.b2, data_items: [w.facePhoto, w.faceTemplate], retention_statement: w.retGen, withdrawal_method: w.wdGen, grievance_contact: w.grv };
    case P.location_at_punch: return { body_text: w.b3, data_items: [w.locPunch], retention_statement: w.retGen, withdrawal_method: w.wdGen, grievance_contact: w.grv };
    case P.location_trail: return { body_text: w.b4, data_items: [w.locShift], retention_statement: w.retLoc, withdrawal_method: w.wdLoc, grievance_contact: w.grv };
    case P.document_storage: return { body_text: w.b5, data_items: [w.photo, w.panPhoto, w.passbookPhoto], retention_statement: w.retGen, withdrawal_method: w.wdGen, grievance_contact: w.grv };
    case P.communications: return { body_text: w.b6, data_items: [w.phone, w.workMsgs], retention_statement: w.retGen, withdrawal_method: w.wdGen, grievance_contact: w.grv };
    default: throw new Error(`no notice text for purpose ${purpose}`);
  }
}
/** The five machine drafts. English is the source and is not flagged. */
export const NEEDS_NATIVE_REVIEW: readonly NoticeLang[] = ['hi', 'or', 'kn', 'bn', 'te'];
export const ALL_PURPOSES: readonly number[] = Object.values(P);
/** The whole set for one purpose, ready for E127. */
export const noticeSet = (purpose: number): { texts: Record<string, NoticeText>; needs_native_review: string[] } =>
  ({ texts: Object.fromEntries(NOTICE_LANGS.map((l) => [l, noticeText(purpose, l)])), needs_native_review: [...NEEDS_NATIVE_REVIEW] });
