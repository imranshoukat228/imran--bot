// Imran Dairy & Livestock — WhatsApp Bot Server
// Official WhatsApp Business API (Cloud API) + Express
// Bot Imran ki tarah baat karta hai — Roman Urdu, dostana lehja.
// Script: bot-script.md (greetings + FAQ + fallback rules, Imran ke diye hue)
//
// Chalane ke liye:
//   1. npm install
//   2. .env file banao (.env.example dekho)
//   3. node bot-server.js
//
// Text + photo/video/sticker/voice note ka jawab deta hai. Delivery
// receipts / status updates ignore karta hai. Document/location waghera
// ka jawab nahi deta.

const express = require('express');

const app = express();
app.use(express.json());

const VERIFY_TOKEN = process.env.VERIFY_TOKEN || 'imran-bot-verify';
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || '';
const PORT = process.env.PORT || 3000;

// ------------------------------------------------------------------
// Coexistence — bot + Imran, ek hi number (03059697106)
// Customer ka message aate hi foran jawab NAHI dete — pehle 1 minute
// rukte hain. Agar is beech Imran WhatsApp Business app se jawab de de,
// to Meta us ka bheja hua message webhook par echo karta hai — us se
// pata chal jata hai ke Imran ne khud jawab de diya, aur bot khamosh
// rehta hai (double reply nahi hota). Agar 1 minute mein Imran ne jawab
// na diya, to bot jawab bhej deta hai.
//
// Aur: jab Imran kisi chat mein khud jawab de de, to bot us chat mein
// 2 ghante tak dobara message nahi karta — Imran khud baat sambhal raha
// hota hai. 2 ghante baad bot dobara normal jawab dene lagta hai.
// (Imran ne 8 Dec 2026 ko kaha: "jab main reply dy doo kisy ko tu wo
// dobara isy message na kray".)
const BUSINESS_NUMBER = (process.env.BUSINESS_NUMBER || '923059697106').replace(/\D/g, '');
const HUMAN_REPLY_WAIT_MS = parseInt(process.env.HUMAN_REPLY_WAIT_MS || '60000', 10);
const pendingReplies = new Map(); // customer number -> { timer, text }

function digitsOnly(n) {
  return String(n || '').replace(/\D/g, '');
}

function cancelPending(customerWaId) {
  const p = pendingReplies.get(customerWaId);
  if (p) {
    clearTimeout(p.timer);
    pendingReplies.delete(customerWaId);
    console.log('Imran ne khud jawab de diya — bot khamosh:', customerWaId);
  }
}

// Imran ne khud jawab de diya — us chat mein bot kitni der khamosh rahe?
// Default 2 ghante. Railway Variables mein HUMAN_COOLDOWN_MS (millisecond)
// se badla ja sakta hai, baghair code change kiye.
const HUMAN_COOLDOWN_MS = parseInt(process.env.HUMAN_COOLDOWN_MS || '7200000', 10);
const humanHandled = new Map(); // customer number -> Imran ke aakhri jawab ka time (ms)

function markHumanReply(customerWaId) {
  const id = digitsOnly(customerWaId);
  humanHandled.set(id, Date.now());
  console.log('Imran ne khud jawab de diya — bot is chat mein 2 ghante khamosh rahega:', id);
}

// Kya bot ko is customer ko abhi jawab dena chahiye? Imran ke jawab ke
// 2 ghante ke andar ho to nahi — Imran khud baat sambhal raha hai.
function isHumanQuiet(customerWaId, now) {
  const id = digitsOnly(customerWaId);
  const last = humanHandled.get(id);
  if (!last) return false;
  const t = now || Date.now();
  if (t - last >= HUMAN_COOLDOWN_MS) {
    humanHandled.delete(id); // waqt guzar gaya — bot dobara bolega
    return false;
  }
  return true;
}

// AI jawab (Google Gemini, free) — 8 Dec 2026, Imran ki farmaish:
// "jasa question ay... AI robot sy jo be question kya jata wo ans dy data"
// Script ko jawab na aaye to AI se poochho. Key na ho to AI band rehta hai
// aur sorry wala jawab jata hai (pehle jaisa). Key Railway Variables mein
// GEMINI_API_KEY ke naam se dalni hai — kabhi chat mein mat bhejo.
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
// 8 Dec 2026: Google ne gemini-2.5-flash naye users ke liye band kar diya
// (har call 404 par fail ho rahi thi) — Google khud gemini-3.5-flash-lite
// istemal karne ko kehta hai. Railway Variables mein GEMINI_MODEL se
// badla ja sakta hai, baghair code change kiye.
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const GEMINI_TIMEOUT_MS = 20000;
// Andaruni nishan (8 Dec 2026): getReply yeh tab deta hai jab AI se poochhna
// ho — customer ko yeh kabhi nahi jata; timer isay AI ke jawab ya BUSY_REPLY
// se badal deta hai. Is liye is ki wording ab koi ahmiyat nahi rakhti.
const UNKNOWN_QUESTION_REPLY = 'Sorry, mujhe is ka jawab nahi pata. Imran abhi busy hai, wo aa kar aap ko clear kar de ga.';

const GEMINI_SYSTEM_PROMPT = 'You are Imran\'s assistant on WhatsApp for "Imran Dairy & Livestock" in Karor Lal Esan, Layyah, Pakistan. Imran is a livestock assistant (LAD). Answer in Roman Urdu (Urdu written in English letters), short (1-2 lines), friendly and simple. Facts you may use: fees Rs 1,000; service in the evening (shaam); area Karor Lal Esan and nearby villages in Layyah; vaccination twice a year (FMD, HS, BQ); deworming every 3 months; AI training completes June 2027. If asked who you are, say you are Imran\'s assistant. Never claim to be Imran. Answer ANY question about knowledge — animals, livestock, farming, veterinary care, or general knowledge — fully and helpfully. For animal-health questions, give general guidance (possible causes, what to check first, when to call a vet) without inventing any medicine dose; if a dose is needed, say Imran will check the pack label and tell them. But if the question is personal about Imran — what he is doing right now, where he is, where he is going — do NOT answer it; reply exactly: "Imran abhi busy hai, jab free hota hai to reply karta hai." Never invent fees, timings, or medicine doses. If you do not know the answer, reply exactly: "Imran abhi busy hai, jab free hota hai to reply karta hai."';

async function askGemini(question) {
  if (!GEMINI_API_KEY) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: 'POST',
        headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: GEMINI_SYSTEM_PROMPT }] },
          contents: [{ parts: [{ text: String(question || '') }] }],
          generationConfig: { maxOutputTokens: 200, temperature: 0.7 },
        }),
        signal: controller.signal,
      }
    );
    clearTimeout(timer);
    const data = await res.json();
    if (!res.ok) {
      console.error('Gemini error:', res.status, JSON.stringify(data).slice(0, 300));
      return null;
    }
    const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const text = parts.map((p) => p.text || '').join('').trim();
    return text || null;
  } catch (err) {
    console.error('Gemini error:', err && err.message);
    return null;
  }
}

// Voice note sunna (8 Dec 2026 — Imran ki farmaish): Meta se audio
// download karo, Gemini se Roman Urdu mein transcribe karwao. Sirf
// transcript wapas deta hai — jawab getReply / AI se milta hai, taake
// personal/knowledge wala rule voice par bhi waisa hi lage jaisa text par.
// Sun na sake (key na ho, download fail, Gemini khamosh) to null — tab
// purana VOICE_REPLY jata hai ("Voice delete na karo...").
// Meta se koi bhi media (photo/video/voice/document) download karna.
// transcribeVoice bhi yahi istemal karta hai — ek hi download ka tareeqa.
async function downloadMetaMedia(mediaId) {
  if (!WHATSAPP_TOKEN || !mediaId) return null;
  try {
    const metaRes = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    });
    const meta = await metaRes.json();
    if (!meta || !meta.url) return null;
    const fileRes = await fetch(meta.url, {
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    });
    if (!fileRes.ok) return null;
    const buf = Buffer.from(await fileRes.arrayBuffer());
    return buf.length ? buf : null;
  } catch (err) {
    console.error('Media download error:', err && err.message);
    return null;
  }
}

async function transcribeVoice(mediaId, preloadedBuf) {
  if (!GEMINI_API_KEY) return null;
  const buf = preloadedBuf || await downloadMetaMedia(mediaId);
  if (!buf || !buf.length) return null;
  try {
    const text = await askGeminiAudio(buf.toString('base64'), 'audio/ogg');
    return text ? text.trim() : null;
  } catch (err) {
    console.error('Voice transcribe error:', err && err.message);
    return null;
  }
}

// Gemini se audio transcribe karwana (gemini-2.5-flash audio samajhta hai).
// Key na ho to null — bilkul askGemini ki tarah.
async function askGeminiAudio(base64, mimeType) {
  if (!GEMINI_API_KEY) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: 'POST',
        headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: 'Transcribe this voice note exactly as spoken. If the speaker speaks Urdu, write the transcription in Roman Urdu (Urdu written in English letters). Return ONLY the transcription, nothing else.' },
              { inlineData: { mimeType: mimeType || 'audio/ogg', data: base64 } },
            ],
          }],
          generationConfig: { maxOutputTokens: 500, temperature: 0 },
        }),
        signal: controller.signal,
      }
    );
    clearTimeout(timer);
    const data = await res.json();
    if (!res.ok) {
      console.error('Gemini audio error:', res.status, JSON.stringify(data).slice(0, 300));
      return null;
    }
    const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const text = parts.map((p) => p.text || '').join('').trim();
    return text || null;
  } catch (err) {
    console.error('Gemini audio error:', err && err.message);
    return null;
  }
}

// ------------------------------------------------------------------
// Archive — business number par aane wala har message save karna
// (8 Dec 2026 — Imran ki farmaish): customer delete-for-everyone kar
// de to bhi copy bachi rahe. WhatsApp ki chat/gallery ke andar bot
// nahi rakh sakta — is liye alag jagah (Cloudinary, free account)
// save hota hai: photo/video/voice file, aur har text message ki apni
// .txt file. Yeh jawab par koi asar nahi dalta — archive fail bhi ho
// jaye to bot ka jawab waisa hi jata hai jaisa pehle.
// Cloud Name aur unsigned preset public hote hain (client-side upload
// ke liye bane hain) — in mein koi secret nahi. API secret kabhi nahi
// chahiye, na code mein hai.
const CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || 'm8pcvqcf';
const CLOUDINARY_UPLOAD_PRESET = process.env.CLOUDINARY_UPLOAD_PRESET || 'imran-bot-upload';
const CLOUDINARY_FOLDER = 'imran-bot';

const MIME_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/3gpp': '3gp',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac',
  'application/pdf': 'pdf', 'text/plain': 'txt',
};

function cloudinaryUploadUrl(resourceType) {
  return `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${resourceType || 'auto'}/upload`;
}

// File ka naam: tareekh_waqt-number-kind.ext
// (jaise 2026-12-08_19-40-32-123_7106_image.jpg). Waqt millisecond tak
// is liye hai ke do file ka naam kabhi aik jaisa na ho — unsigned
// upload mein overwrite hamesha false hota hai, is liye purani file
// wapas milti, nayi save nahi hoti.
function archiveFileName(senderWaId, kind, mimeType, date) {
  const d = date || new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
  const ext = MIME_EXT[mimeType] || 'bin';
  const tail = digitsOnly(senderWaId).slice(-4);
  return `${stamp}_${tail}_${kind}.${ext}`;
}

// Chat-log ki aik line: [2026-12-08 19:40] 92321xxxxxxx: message text
function formatLogLine(senderWaId, text, date) {
  const d = date || new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `[${stamp}] ${digitsOnly(senderWaId)}: ${String(text || '').replace(/\n/g, ' ')}`;
}

async function uploadToCloudinary(buffer, fileName, resourceType) {
  try {
    const form = new FormData();
    form.append('file', new Blob([buffer]), fileName);
    form.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
    form.append('folder', CLOUDINARY_FOLDER);
    // NOTE (8 Dec 2026): unsigned upload mein 'overwrite' aur 'invalidate'
    // bhejna mana hai — Cloudinary 400 de deta hai ("Overwrite parameter
    // is not allowed when using unsigned upload"). Is liye yeh do
    // parameter yahan bilkul nahi bhejte. Har file ka naam waise bhi
    // millisecond tak unique hota hai, is liye overwrite ki zaroorat
    // nahi. (Pehla version yeh do parameter bhejta tha — 8 Dec 2026
    // 19:55-19:56 ki teenon upload isi wajah se fail hui thin.)
    const res = await fetch(cloudinaryUploadUrl(resourceType), { method: 'POST', body: form });
    const data = await res.json();
    if (!res.ok || !data.secure_url) {
      console.error('Cloudinary upload error:', res.status, JSON.stringify(data).slice(0, 300));
      return null;
    }
    return data.secure_url;
  } catch (err) {
    console.error('Cloudinary upload error:', err && err.message);
    return null;
  }
}

// Pehle se download hua media buffer save karna — jawab se alag, chup chaap.
async function archiveBuffer(senderWaId, buf, kind, mimeType) {
  try {
    const url = await uploadToCloudinary(buf, archiveFileName(senderWaId, kind, mimeType), 'auto');
    if (url) console.log('Archive: media save ho gaya:', senderWaId, kind, url);
  } catch (err) {
    console.error('Archive media error:', err && err.message);
  }
}

// Media (photo/video/voice/document) save karna — download + upload.
async function archiveMedia(senderWaId, mediaId, kind, mimeType) {
  const buf = await downloadMetaMedia(mediaId);
  if (!buf) { console.log('Archive: media download nahi hua:', senderWaId, kind); return; }
  await archiveBuffer(senderWaId, buf, kind, mimeType);
}

// Text save karna — har message ki apni chhoti .txt file (Cloudinary
// raw). Aik hi chat-log.txt dobara upload nahi ho sakti: unsigned
// upload mein overwrite hamesha false hota hai, is liye doosri dafa
// purani file hi wapas milti, nayi line save nahi hoti. Har message
// ki file ka naam tareekh + waqt (millisecond) + number se unique
// hota hai, is liye koi message ghumta nahi.
async function archiveText(senderWaId, text) {
  try {
    const line = formatLogLine(senderWaId, text);
    const fileName = archiveFileName(senderWaId, 'text', 'text/plain');
    const url = await uploadToCloudinary(Buffer.from(line + '\n', 'utf8'), fileName, 'raw');
    if (url) console.log('Archive: text save ho gaya:', senderWaId);
  } catch (err) {
    console.error('Archive text error:', err && err.message);
  }
}

// replyOverride: photo/video/sticker ke liye pehle se tay jawab (getReply ke baghair)
function scheduleReply(customerWaId, text, replyOverride) {
  const id = digitsOnly(customerWaId);
  // Imran ne is chat mein khud jawab diya tha (2 ghante ke andar) —
  // bot dobara message na kare. Imran khud baat sambhal raha hai.
  if (isHumanQuiet(id)) {
    console.log('Imran ne is chat mein khud jawab diya tha — bot khamosh rahega:', id);
    if (text) console.log('Customer ne kaha:', id, text);
    return;
  }
  cancelPending(id); // purana pending jawab hatao (naye message ka jawab dena hai)
  const timer = setTimeout(async () => {
    pendingReplies.delete(customerWaId);
    let reply = replyOverride || getReply(text);
    // Script ko jawab na aaye to AI se poochho. AI jawab na de to busy wala
    // jawab jata hai — sorry wala jawab ab customer ko nahi jata (8 Dec 2026).
    // UNKNOWN_QUESTION_REPLY sirf andaruni nishan hai (AI bulane ke liye).
    if (!replyOverride && reply === UNKNOWN_QUESTION_REPLY) {
      const aiReply = await askGemini(text);
      reply = aiReply || BUSY_REPLY;
    }
    if (reply) {
      await sendWhatsAppMessage(customerWaId, reply);
    }
  }, HUMAN_REPLY_WAIT_MS);
  pendingReplies.set(customerWaId, { timer, text });
  console.log('Customer message mila, bot 1 minute rukega:', customerWaId);
  // Customer ne kya kaha — log mein, taake Imran baad mein dekh kar theek kar sake
  if (text) console.log('Customer ne kaha:', customerWaId, text);
}

// ------------------------------------------------------------------
// Bot ka dimagh — Imran ke diye hue jawab (bot-script.md se)
// getReply(text) -> jawab (string) ya null (jawab na dena ho)
// ------------------------------------------------------------------

function normalize(text) {
  return ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
}

function has(t, ...words) {
  return words.some((w) => t.includes(' ' + w + ' ') || t.includes(w));
}

// Imran ke diye hue khaas jawab (6 Dec 2026)
const MEDIA_REPLY = 'Photos/video delete na karo, Imran busy hai, jab free hota hai to dekh lega.';
const VOICE_REPLY = 'Voice delete na karo, Imran busy hai, jab free hota hai to reply karta hai, agar emergency hai to call kar lo.';
// Busy wala jawab (8 Dec 2026, Imran ki hidayat): personal sawal ho ya koi
// baat samajh na aaye — bas yahi ek jawab. "G, bolain, main aap ke liye
// hoon yahan" wala jawab Imran ne band kar diya.
const BUSY_REPLY = 'Imran abhi busy hai, jab free hota hai to reply karta hai.';

function getReply(rawText) {
  const raw = String(rawText || '');
  // Sirf emoji / nishan — koi lafz nahi (jaise 👍 ya 😊)
  if (raw.trim() && !/[a-z0-9\u0600-\u06FF]/i.test(raw)) {
    return BUSY_REPLY;
  }
  const t = normalize(rawText);
  if (!t.trim()) return null;

  // --- Greetings (pehle, kyunki in mein "kya/kaise" bhi aata hai) ---
  if (has(t, 'assalam', 'aslam', 'aoa', 'salam')) {
    return 'Walaikum Salam';
  }
  // Haal poochna — Imran ke lafz (6 Dec 2026)
  if (has(t, 'kaise ho', 'kese ho', 'kesy ho', 'kaisy ho', 'kya haal', 'haal chaal', 'kaisa ho', 'kaisi ho', 'suna')) {
    return 'Alhamdulillah main theek, aap sunao';
  }
  // Kya kar rahe ho — personal sawal (8 Dec 2026, Imran ki hidayat):
  // pehle yeh "Bas, itna kuch nahi" tha, phir personal wala, ab sirf busy
  // wala jawab (8 Dec 2026 — "G, bolain" band, personal + na-samajh → busy).
  // Spellings: "kr rhaa / kar rha / kr raha" bhi (screenshot 8 Dec 2026).
  if (has(t, 'kya kar rahe', 'kya kr rhe', 'kia kar rahe', 'kya kar rhe', 'kya kar raha', 'kia kar rhe', 'kya kr rha', 'kya kar rha', 'kia kr rha', 'kia kar rha', 'kya kr raha', 'kia kr raha')) {
    return BUSY_REPLY;
  }
  // Aj kya kya kiya — personal sawal (8 Dec 2026, screenshot se)
  if (has(t, 'aj kya kya', 'aaj kya kya', 'aj kya kia', 'aaj kya kia', 'aj kya kiya', 'aaj kya kiya')) {
    return BUSY_REPLY;
  }
  // Kahan ja rahe ho — personal sawal (8 Dec 2026)
  if (has(t, 'kahan ja rahe', 'kidhar ja rahe', 'kahan jaa rahe', 'kidhar jaa rahe', 'kahan ja rhe', 'kidhar ja rhe')) {
    return BUSY_REPLY;
  }
  // Kahan ho — personal sawal (8 Dec 2026 — pehle assistant wala jawab tha,
  // Imran ne badal kar sirf busy wala kar diya).
  if (has(t, 'kahan ho', 'kidhar ho')) {
    return BUSY_REPLY;
  }
  // Apna taaruf — Imran ke lafz (8 Dec 2026): "Main Imran ka assistant hoon."
  // (19:29 — Imran ne kaha tum-kon-ho ka jawab yahi rahe; busy wala nahi.)
  if (has(t, 'kon ho', 'kon hai', 'kon hain', 'kaun ho', 'tum kon', 'aap kon', 'ap kon', 'tera naam', 'tumhara naam', 'apna naam', 'naam kya', 'who are you', 'your name')) {
    return 'Main Imran ka assistant hoon.';
  }
  // Hlo / hello / hi — (8 Dec 2026 — "G, bolain" band, ab busy wala jawab)
  if (has(t, ' hlo ', ' hello ', ' hi ', ' hey ', ' hy ')) {
    return BUSY_REPLY;
  }

  // --- Shukriya / Alvida (chhota izafa — Imran chahe to hata sakta hai) ---
  if (has(t, 'shukriya', 'thanks', 'thank you', 'shukran')) {
    return 'Koi baat nahi, khush raho!';
  }
  if (has(t, 'allah hafiz', 'bye', 'khuda hafiz')) {
    return 'Allah Hafiz!';
  }

  // --- FAQ ---
  // Pehle khaas topic (vaccination, deworming...) phir aam "kab" — warna
  // "vaccination kab karwani hai" ka jawab ghalat "shaam" aa jata hai.
  if (has(t, 'fee', 'fees', 'paisa', 'paisy', 'charges', 'rate', 'kitne paise')) {
    return 'Fees Rs 1,000 hai.';
  }
  if (has(t, 'kahan', 'kis gaon', 'gaon', 'ilaqa', 'location', 'kahan se', 'kis jaga')) {
    return 'Main Karor Lal Esan, Layyah ke aas-paas ke gaon mein kaam karta hoon. Aap apna gaon bata dein.';
  }
  if (has(t, 'vaccin', 'teeka', 'tika', 'teka')) {
    return 'Vaccination saal mein 2 baar hoti hai — FMD, HS (Galghotu), BQ. Aap apne janwar ki tafseel bata dein.';
  }
  if (has(t, 'deworm', 'keera', 'keeron', 'kirm', 'keere')) {
    return 'Har 3 mahine baad. Agar janwar kamzor ho ya doodh kam ho to foran bata dein.';
  }
  if (has(t, 'nasal', 'artificial', 'insemination', ' ai ')) {
    return 'AI ki training June 2027 mein complete hogi — us ke baad main AI bhi karunga. Abhi vaccination, deworming aur ilaaj karta hoon.';
  }
  if (has(t, 'beemar', 'bimar', 'ilaaj', 'ilaj', 'bukhar', 'zakham', 'mariz')) {
    return 'Haan, basic ilaaj karta hoon — bukhar, zakham, deworming. Agar bimari serious ho to vet doctor ko bulane ka mashwara dunga.';
  }
  if (has(t, 'khareed', 'kharid', 'bechna', 'bechni', 'bechna hai', 'lena hai')) {
    return 'Haan, main madad kar sakta hoon. Aap janwar ki tafseel (umar, doodh, qeemat) bhej dein.';
  }
  if (has(t, 'doodh kam', 'doodh')) {
    return 'Doodh kam hone ki wajah check karni hogi. Aap janwar ki tafseel bhej dein, main bata dunga.';
  }
  if (has(t, 'rabta', 'number', 'contact', 'phone')) {
    return 'Isi number par WhatsApp karein. Aap apna gaon aur masla likh dein, main jald jawab dunga.';
  }
  if (has(t, 'kab', 'timing', 'kis waqt', 'aa sakte', 'aao ge', 'kab aao', 'kab aao ge', 'time')) {
    return 'Main shaam ko aata hoon.';
  }

  // --- Ek-do lafz (jaise "ok", "theek hai") — koi khaas rule na laga ho to ---
  const wordCount = t.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount <= 2) {
    return BUSY_REPLY;
  }

  // --- Fallback rules (Imran ke diye hue, 8 Dec 2026) ---
  // Sawal jaisa lage lekin jawab na pata ho -> AI se poochho (timer mein).
  // UNKNOWN_QUESTION_REPLY sirf andaruni nishan hai — customer ko yeh
  // kabhi nahi jata; AI jawab na de to busy wala jawab jata hai.
  const questionWords = ['kya', 'kab', 'kitna', 'kitne', 'kaise', 'kese', 'kahan', 'kon', 'kyun', 'kis'];
  const looksLikeQuestion = rawText.includes('?') || questionWords.some((w) => t.includes(' ' + w + ' '));
  if (looksLikeQuestion) {
    return UNKNOWN_QUESTION_REPLY;
  }
  // Samajh na aaye (8 Dec 2026 — "samajh nahi aayi, dobara batao" wala jawab
  // Imran ne cancel kar diya; "G, bolain" bhi band): pehle AI se poochho;
  // AI na bataye to busy wala jawab (timer mein hota hai).
  return UNKNOWN_QUESTION_REPLY;
}

// ------------------------------------------------------------------
// WhatsApp Cloud API — jawab bhejna
// ------------------------------------------------------------------

async function sendWhatsAppMessage(to, body) {
  if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) {
    console.log('[DRY RUN] To:', to, '| Reply:', body);
    console.log('WHATSAPP_TOKEN ya PHONE_NUMBER_ID set nahi hai — message bheja nahi gaya.');
    return;
  }
  const res = await fetch(`https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body },
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    console.error('WhatsApp send error:', JSON.stringify(data));
  } else {
    console.log('Sent to', to, ':', body);
  }
}

// ------------------------------------------------------------------
// Webhook — Meta is ko call karta hai
// ------------------------------------------------------------------

// GET /webhook — Meta verification (hub.challenge wapas bhejna)
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('Webhook verified.');
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// POST /webhook — aane wale messages
app.post('/webhook', async (req, res) => {
  res.sendStatus(200); // Meta ko foran OK — jawab baad mein bhejte hain
  try {
    const entry = req.body.entry && req.body.entry[0];
    const changes = entry && entry.changes && entry.changes[0];
    const value = changes && changes.value;
    const messages = (value && value.messages) || [];
    const contacts = (value && value.contacts) || [];
    for (const msg of messages) {
      // Imran ne app se bheja hua message (echo) — us customer ke liye
      // bot ka pending jawab cancel kar do (Imran ne khud jawab de diya).
      if (digitsOnly(msg.from) === BUSINESS_NUMBER) {
        const recipient = contacts[0] && contacts[0].wa_id;
        if (recipient) {
          cancelPending(digitsOnly(recipient));
          markHumanReply(digitsOnly(recipient));
        } else {
          // Kis customer ko jawab diya, pata na chale to sab pending rok do
          [...pendingReplies.keys()].forEach((id) => {
            cancelPending(id);
            markHumanReply(id);
          });
        }
        continue;
      }
      // Photo/video bheje to save bhi kar lo (archive), phir Imran ke lafz
      // (6 Dec 2026) — delete na karein
      if (msg.type === 'image' || msg.type === 'video') {
        const media = msg.image || msg.video;
        if (media && media.id) archiveMedia(digitsOnly(msg.from), media.id, msg.type, media.mime_type);
        scheduleReply(digitsOnly(msg.from), '', MEDIA_REPLY);
        continue;
      }
      // Sticker bheje to busy wala jawab (8 Dec 2026 — "G, bolain" band)
      if (msg.type === 'sticker') {
        scheduleReply(digitsOnly(msg.from), '', BUSY_REPLY);
        continue;
      }
      // Voice note aaye to pehle suno (8 Dec 2026) — Gemini se transcribe
      // karwao, phir transcript par wahi jawab jo text par milta (personal /
      // knowledge / FAQ). Sun na sake to Imran ke lafz (6 Dec 2026).
      if (msg.type === 'audio') {
        const mediaId = msg.audio && msg.audio.id;
        // Voice pehle ek dafa download karo — phir usi se transcribe bhi
        // aur archive (save) bhi, dobara download kiye baghair.
        const buf = mediaId ? await downloadMetaMedia(mediaId) : null;
        if (buf) archiveBuffer(digitsOnly(msg.from), buf, 'voice', (msg.audio && msg.audio.mime_type) || 'audio/ogg');
        const heard = buf ? await transcribeVoice(mediaId, buf) : null;
        if (heard) {
          console.log('Voice note suna:', digitsOnly(msg.from), heard);
          archiveText(digitsOnly(msg.from), '[voice] ' + heard);
          scheduleReply(digitsOnly(msg.from), heard);
        } else {
          scheduleReply(digitsOnly(msg.from), '', VOICE_REPLY);
        }
        continue;
      }
      // Document aaye to save kar lo (jawab nahi dete — pehle jaisa)
      if (msg.type === 'document' && msg.document && msg.document.id) {
        archiveMedia(digitsOnly(msg.from), msg.document.id, 'document', msg.document.mime_type);
      }
      if (msg.type !== 'text') continue; // document/location waghera ka jawab nahi
      archiveText(digitsOnly(msg.from), msg.text && msg.text.body);
      scheduleReply(digitsOnly(msg.from), msg.text && msg.text.body);
    }
  } catch (err) {
    console.error('Webhook error:', err);
  }
});

app.get('/', (req, res) => res.send('Imran Dairy & Livestock — WhatsApp Bot chal raha hai.'));

if (require.main === module) {
  app.listen(PORT, () => console.log(`Bot server chal raha hai — port ${PORT}`));
}

module.exports = { getReply, app, BUSY_REPLY, MEDIA_REPLY, VOICE_REPLY, markHumanReply, isHumanQuiet, HUMAN_COOLDOWN_MS, askGemini, askGeminiAudio, GEMINI_MODEL, UNKNOWN_QUESTION_REPLY, archiveFileName, formatLogLine, cloudinaryUploadUrl, CLOUDINARY_CLOUD_NAME, CLOUDINARY_UPLOAD_PRESET };
