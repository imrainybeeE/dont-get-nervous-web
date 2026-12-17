import type { ScriptLanguage } from "../ScriptModel/index.ts";
import { graphemes, isIdeographic, isLetter, trimmingWhitespacesAndNewlines } from "../Support/Text.ts";

// Language detection for imported text, with no browser API to lean on. It decides between the three script
// languages only: mostly Han characters is Mandarin (simplified or traditional), otherwise the common English and
// Malay (or Indonesian) words in the text vote. Any
// Latin text of 20 characters or more gets one of the three, so a tied vote goes to English, as it does for text with no telling
// words. Text with neither Han nor Latin letters gives undefined.
export const LanguageDetector = {
  detect(text: string): ScriptLanguage | undefined {
    const sample = trimmingWhitespacesAndNewlines(text);
    if (graphemes(sample).length < 20) return undefined;
    let letters = 0;
    let han = 0;
    for (const scalar of sample) {
      if (!isLetter(scalar)) continue;
      letters += 1;
      if (isIdeographic(scalar)) han += 1;
    }
    if (letters === 0) return undefined;
    if (han / letters >= 0.5) return "zh";
    if (!/\p{Script=Latin}/u.test(sample)) return undefined;
    let english = 0;
    let malay = 0;
    for (const word of sample.toLowerCase().match(/\p{L}+/gu) ?? []) {
      if (englishWords.has(word)) english += 1;
      if (malayWords.has(word)) malay += 1;
      else if (!englishWords.has(word) && !looksEnglish.test(word) && (malayAffix.test(word) || malayPassive.test(word))) malay += 1;
    }
    return malay > english ? "ms" : "en";
  },
};

const englishWords = new Set(
  ("the a an and or but of to in on at for from with by about as is are was were be been am will would can could "
    + "should have has had do does did not no this that these those it its i you he she we they me him her us them my "
    + "your his our their what which who when where why how all there here so if than then very just more most some "
    + "today morning good thank everyone friends teachers").split(" "),
);

const malayWords = new Set(
  ("yang dan di ke dari ini itu saya kita kami anda kamu mereka dia untuk dengan pada dalam tidak bukan ada akan "
    + "adalah ialah juga atau tetapi tapi kerana karena sudah telah boleh bisa ingin mahu mau sangat lebih semua oleh "
    + "bagi hari apa siapa bagaimana mengapa kenapa tentang cerita sekolah pagi selamat terima kasih guru kawan "
    + "rakan sudi seluruh masyarakat negara sambil sejak sebelum selepas antara setiap bahawa supaya agar "
    + "walaupun apabila sehingga seolah selain tanpa terhadap daripada kepada melalui merupakan masih pernah").split(" "),
);

// Common Malay morphology provides evidence even for words absent from the small vocabulary.
// Require a substantial stem; an isolated short prefix is not a language signal. meN- takes the form the next sound
// allows (membaca, menulis, mengambil, menyanyi, melihat), so English me- words (message, medical) don't match it.
const malayAffix = /^(?:(?:me[lmnrwy]|mem[abefiopu]|men[acdeijotuz]|meng[aeioughk]|meny[aeiou]|ber[a-z])[a-z]{3,}|(?:ke|pe|per|pen|pem|peng|peny)[a-z]{3,}an|[a-z]{4,}(?:kan|nya))$/u;

// Spellings Malay doesn't use: these digraphs and letters, -tion and -ed, and a final pair of consonants other than ng
// (members, membership, mentioned).
const looksEnglish = /th|ph|sh|ch|ck|wh|ee|oo|ie|tion|[qx]|ed$|(?!ng$)[b-df-hj-np-tv-z]{2}$/u;

// Unlike ber- and meng-, di- is also common in English. Match familiar Malay verb stems
// instead of treating words such as digital, discussion and divide as Malay evidence.
const malayPassive = /^di(?:ambil|baca|bawa|beri|buat|buka|catat|dengar|hantar|jaga|jual|kaji|kenal|lihat|makan|pilih|salin|simpan|susun|tanya|terima|tulis|ubah|ukur)(?:kan|i|nya)?$/u;
