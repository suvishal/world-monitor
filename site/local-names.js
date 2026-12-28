"use strict";
// Each city's name as it is written locally: [language code, name].
// Languages follow the state. Hindi is used where it is the main official language.

const LOCAL_NAMES = {
  "agra": ["hi", "आगरा"], "ahmedabad": ["gu", "અમદાવાદ"], "ajmer": ["hi", "अजमेर"], "akola": ["mr", "अकोला"],
  "aligarh": ["hi", "अलीगढ़"], "amravati": ["mr", "अमरावती"], "amritsar": ["pa", "ਅੰਮ੍ਰਿਤਸਰ"], "anand": ["gu", "આણંદ"],
  "asansol": ["bn", "আসানসোল"], "ballari": ["kn", "ಬಳ್ಳಾರಿ"], "bardhaman": ["bn", "বর্ধমান"], "bareilly": ["hi", "बरेली"],
  "belagavi": ["kn", "ಬೆಳಗಾವಿ"], "bengaluru": ["kn", "ಬೆಂಗಳೂರು"], "berhampur": ["or", "ବ୍ରହ୍ମପୁର"], "bhavnagar": ["gu", "ભાવનગર"],
  "bhilai": ["hi", "भिलाई"], "bhiwandi": ["mr", "भिवंडी"], "bhopal": ["hi", "भोपाल"], "bhubaneswar": ["or", "ଭୁବନେଶ୍ୱର"],
  "bikaner": ["hi", "बीकानेर"], "bilaspur": ["hi", "बिलासपुर"], "bokaro": ["hi", "बोकारो"], "chandigarh": ["hi", "चंडीगढ़"],
  "chennai": ["ta", "சென்னை"], "chhatrapati-sambhajinagar": ["mr", "छत्रपती संभाजीनगर"], "coimbatore": ["ta", "கோயம்புத்தூர்"], "cuttack": ["or", "କଟକ"],
  "dahod": ["gu", "દાહોદ"], "dehradun": ["hi", "देहरादून"], "delhi": ["hi", "दिल्ली"], "dhanbad": ["hi", "धनबाद"],
  "dhule": ["mr", "धुळे"], "dombivli": ["mr", "डोंबिवली"], "durgapur": ["bn", "দুর্গাপুর"], "erode": ["ta", "ஈரோடு"],
  "faridabad": ["hi", "फरीदाबाद"], "ghaziabad": ["hi", "ग़ाज़ियाबाद"], "gorakhpur": ["hi", "गोरखपुर"], "guntur": ["te", "గుంటూరు"],
  "gurugram": ["hi", "गुरुग्राम"], "guwahati": ["as", "গুৱাহাটী"], "gwalior": ["hi", "ग्वालियर"], "hamirpur": ["hi", "हमीरपुर"],
  "hubballi-dharwad": ["kn", "ಹುಬ್ಬಳ್ಳಿ-ಧಾರವಾಡ"], "hyderabad": ["te", "హైదరాబాదు"], "indore": ["hi", "इंदौर"], "jabalpur": ["hi", "जबलपुर"],
  "jaipur": ["hi", "जयपुर"], "jalandhar": ["pa", "ਜਲੰਧਰ"], "jalgaon": ["mr", "जळगाव"], "jammu": ["hi", "जम्मू"],
  "jamnagar": ["gu", "જામનગર"], "jamshedpur": ["hi", "जमशेदपुर"], "jhansi": ["hi", "झाँसी"], "jodhpur": ["hi", "जोधपुर"],
  "kakinada": ["te", "కాకినాడ"], "kalaburagi": ["kn", "ಕಲಬುರಗಿ"], "kannur": ["ml", "കണ്ണൂർ"], "kanpur": ["hi", "कानपुर"],
  "karimnagar": ["te", "కరీంనగర్"], "karnal": ["hi", "करनाल"], "kochi": ["ml", "കൊച്ചി"], "kolhapur": ["mr", "कोल्हापूर"],
  "kolkata": ["bn", "কলকাতা"], "kollam": ["ml", "കൊല്ലം"], "kota": ["hi", "कोटा"], "kozhikode": ["ml", "കോഴിക്കോട്"],
  "kumbakonam": ["ta", "கும்பகோணம்"], "kurnool": ["te", "కర్నూలు"], "lucknow": ["hi", "लखनऊ"], "ludhiana": ["pa", "ਲੁਧਿਆਣਾ"],
  "madurai": ["ta", "மதுரை"], "malappuram": ["ml", "മലപ്പുറം"], "mangaluru": ["kn", "ಮಂಗಳೂರು"], "mathura": ["hi", "मथुरा"],
  "meerut": ["hi", "मेरठ"], "mohali": ["pa", "ਮੋਹਾਲੀ"], "moradabad": ["hi", "मुरादाबाद"], "mumbai": ["mr", "मुंबई"],
  "mysuru": ["kn", "ಮೈಸೂರು"], "nadiad": ["gu", "નડિયાદ"], "nagpur": ["mr", "नागपूर"], "nanded": ["mr", "नांदेड"],
  "nashik": ["mr", "नाशिक"], "navi-mumbai": ["mr", "नवी मुंबई"], "nellore": ["te", "నెల్లూరు"], "noida": ["hi", "नोएडा"],
  "patna": ["hi", "पटना"], "pimpri-chinchwad": ["mr", "पिंपरी-चिंचवड"], "prayagraj": ["hi", "प्रयागराज"], "puducherry": ["ta", "புதுச்சேரி"],
  "pune": ["mr", "पुणे"], "purulia": ["bn", "পুরুলিয়া"], "raichur": ["kn", "ರಾಯಚೂರು"], "raipur": ["hi", "रायपुर"],
  "rajamahendravaram": ["te", "రాజమహేంద్రవరం"], "rajkot": ["gu", "રાજકોટ"], "ranchi": ["hi", "राँची"], "ratlam": ["hi", "रतलाम"],
  "rourkela": ["or", "ରାଉରକେଲା"], "saharanpur": ["hi", "सहारनपुर"], "salem": ["ta", "சேலம்"], "sangli": ["mr", "सांगली"],
  "shimla": ["hi", "शिमला"], "siliguri": ["bn", "শিলিগুড়ি"], "solapur": ["mr", "सोलापूर"], "srinagar": ["ur", "سرینگر"],
  "surat": ["gu", "સુરત"], "thanjavur": ["ta", "தஞ்சாவூர்"], "thiruvananthapuram": ["ml", "തിരുവനന്തപുരം"], "thrissur": ["ml", "തൃശ്ശൂർ"],
  "tiruchirappalli": ["ta", "திருச்சிராப்பள்ளி"], "tirunelveli": ["ta", "திருநெல்வேலி"], "tiruvannamalai": ["ta", "திருவண்ணாமலை"], "ujjain": ["hi", "उज्जैन"],
  "vadodara": ["gu", "વડોદરા"], "varanasi": ["hi", "वाराणसी"], "vasai-virar": ["mr", "वसई-विरार"], "vellore": ["ta", "வேலூர்"],
  "vijayapura": ["kn", "ವಿಜಯಪುರ"], "vijayawada": ["te", "విజయవాడ"], "visakhapatnam": ["te", "విశాఖపట్నం"], "warangal": ["te", "వరంగల్"]
};
