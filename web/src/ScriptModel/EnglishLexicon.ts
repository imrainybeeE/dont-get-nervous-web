import { NumberWords } from "./NumberWords.ts";

// English content-word flags. The function words, measured by hand, are the ones tagged as
// determiner, preposition, pronoun, conjunction, particle or interjection; the rules cover the words whose class it
// decides from context. Both were measured by tagging the words in many sentences.

const closedClass = new Set([
  // Determiners
  "a", "an", "the", "this", "that", "these", "those", "my", "your", "his", "her", "its", "our", "their", "some", "any",
  "no", "every", "each", "either", "neither", "all", "both", "another", "whose",
  // Prepositions (taggers also file subordinating conjunctions here)
  "about", "above", "across", "after", "against", "along", "although", "amid", "among", "around", "as", "at", "because",
  "before", "below", "beneath", "beside", "besides", "between", "beyond", "by", "despite", "down", "during", "except",
  "for", "from", "if", "in", "inside", "into", "lest", "near", "of", "off", "on", "onto", "out", "outside", "over",
  "per", "since", "than", "through", "throughout", "till", "to", "toward", "towards", "under", "underneath", "unless",
  "unlike", "until", "up", "upon", "versus", "vs", "via", "whereas", "whether", "while", "with", "within", "without",
  // Pronouns
  "i", "me", "mine", "myself", "you", "yours", "yourself", "yourselves", "he", "him", "himself", "she", "hers",
  "herself", "it", "itself", "we", "us", "ours", "ourselves", "they", "them", "theirs", "themselves", "oneself", "who",
  "whom", "whoever", "what", "whatever", "which", "whichever", "when", "whenever", "where", "wherever", "why", "how",
  // Conjunctions
  "and", "or", "but", "nor", "plus",
  // Interjections
  "oh", "ah", "alas", "hey", "hello", "hi", "hmm", "ok", "okay", "wow", "yeah", "yes", "please", "goodbye",
]);

/** "like" is a verb after these ("I like", "would like", "really like"), a preposition otherwise. */
const beforeVerbLike = new Set(["i", "you", "we", "they", "would", "really", "to", "do", "not", "also", "still", "just", "all"]);
/** "there" is a pronoun before these ("there is"), an adverb otherwise ("went there"). */
const afterExistentialThere = new Set([
  "is", "are", "was", "were", "be", "been", "will", "would", "has", "have", "had", "may", "might", "must", "should",
  "can", "could", "seems", "seem",
]);
const determiners = new Set(["the", "a", "an", "this", "that", "our", "my", "your", "his", "her", "their", "its"]);
// Directional adverbs and verb particles share spellings with prepositions. A tagger often
// treats particles of established phrasal verbs as closed, but literal motion as adverbial.
const motionVerbs = new Set([
  "walk", "walks", "walked", "walking", "go", "goes", "went", "gone", "going",
  "come", "comes", "came", "coming", "move", "moves", "moved", "moving",
  "step", "steps", "stepped", "stepping", "run", "runs", "ran", "running",
]);
const subjectPronouns = new Set(["i", "you", "he", "she", "we", "they", "it"]);
const questionSubjects = new Set(["anyone", "anybody", "someone", "somebody", "everyone", "everybody"]);
const modals = new Set(["can", "could", "will", "would", "should", "shall", "may", "might", "must"]);
const copulas = new Set(["am", "is", "are", "was", "were", "be", "been", "being"]);
const objectPronouns = new Set(["me", "you", "him", "her", "it", "us", "them"]);
const writeVerbs = new Set(["write", "writes", "writing", "wrote", "written"]);
const isNumberWord = (word: string | undefined): boolean => word !== undefined && (NumberWords.isEnglishNumberWord(word) || /^\d/.test(word));

export const EnglishLexicon = {
  /** Whether `words[i]` (lower-cased words of one sentence) is a closed-class word in its context. */
  isClosedClass(words: readonly string[], i: number): boolean {
    const word = words[i] ?? "";
    const previous = words[i - 1];
    const next = words[i + 1];
    const beforePrevious = words[i - 2];
    const followsMotion = previous !== undefined && motionVerbs.has(previous);
    const followsCopula = previous !== undefined && copulas.has(previous);
    const followsSubject = previous !== undefined && subjectPronouns.has(previous);
    // A tagger splits a contraction and tags its first part: "that's" is "that", "there's" is existential "there".
    const apostrophe = word.search(/['’ʼ]/);
    if (apostrophe > 0) {
      const head = word.slice(0, apostrophe);
      return head === "there" || closedClass.has(head);
    }
    switch (word) {
      case "like":
        return !(previous !== undefined && (beforeVerbLike.has(previous) || /n['’]t$/.test(previous)
          || /^(?:i|you|he|she|we|they)['’ʼ]d$/.test(previous)
          || (questionSubjects.has(previous) && beforePrevious !== undefined && modals.has(beforePrevious))));
      case "please":
        // Infinitive or question-medial adverb, versus an imperative politeness marker.
        return !(previous === "to" || (followsSubject && beforePrevious !== undefined && modals.has(beforePrevious)));
      case "say":
        // A tagger treats initial "say hello/goodbye" as a greeting expression.
        return i === 0 && (next === "hello" || next === "goodbye");
      case "well":
        return previous === "oh" || (i === 0 && !(next === "done" || next?.endsWith("ed")));
      case "there":
        return next !== undefined
          ? afterExistentialThere.has(next) || (i === 0 && subjectPronouns.has(next))
            || previous === "over"
          : previous !== undefined && (previous === "hello" || previous === "hi");
      case "right":
        return previous === "about" || (i === 0 && (next === "after" || next === "before"
          || next === "let's" || next === "let’s" || (next !== undefined && subjectPronouns.has(next))));
      case "dear":
        return previous === "oh";
      case "all":
        return previous !== "at" && !(followsCopula && next === undefined)
          && next !== "together" && !(next === "the" && words[i + 2] === "way");
      case "either":
        return next !== undefined;
      case "okay":
      case "ok":
        return !followsCopula;
      case "yet":
        return i === 0;
      case "while":
        return previous !== "a" && previous !== "the";
      case "about":
        return !(followsCopula && next === "to");
      case "around":
        return !(next === undefined || next.endsWith("ly")
          || (previous !== undefined && /^(?:wait|waits|waited|waiting)$/.test(previous)));
      case "down":
        return !(i === 0 || followsMotion || followsCopula
          || (previous !== undefined && (writeVerbs.has(previous) || /^(?:count|slow|cool)(?:s|ed|ing)?$/.test(previous)))
          || (previous !== undefined && objectPronouns.has(previous) && beforePrevious !== undefined && writeVerbs.has(beforePrevious)));
      case "out":
        return !((followsMotion || followsCopula) && (next === undefined || next === "together"));
      case "up":
        return i !== 0;
      case "off":
        return !(followsMotion && next === undefined);
      case "along":
        return !(next === undefined || (followsMotion && (next === "with" || next === "for")));
      case "over":
        return !(followsMotion && next === undefined);
      case "inside":
      case "outside":
      case "near":
      case "before":
        return next !== undefined;
      case "back":
        return previous !== undefined && /^(?:give|gives|gave|given|giving)$/.test(previous);
      case "away":
        return previous !== undefined && /^(?:give|gives|gave|given|giving|put|puts|putting)$/.test(previous);
      case "oh":
        return !(isNumberWord(previous) && isNumberWord(next));
      case "though":
      case "behind":
        return next !== undefined;
      case "past":
        return !(previous !== undefined && determiners.has(previous));
      default:
        return closedClass.has(word);
    }
  },
};
