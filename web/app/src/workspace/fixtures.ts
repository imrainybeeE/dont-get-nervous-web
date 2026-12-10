import { Script, ScriptDocument } from "../../../src/ScriptModel/index.ts";
export interface Tab { id: string; name: string; script?: Script; document?: ScriptDocument }
export interface Message { role: "coach" | "me"; text: string; bold?: boolean }
function tab(id: string, name: string, body: string): Tab {
  const script = Script.make({title: name, body, language: "en"});
  return {id, name, script, document: new ScriptDocument(script)};
}
export function initialTabs(): Tab[] { return [
  tab("main", "Main pitch", "# Opening\n\nGood morning, judges. Today I want to tell you about a problem every student has, but nobody talks about.\n\nIn 2026, forty two percent of us said public speaking was our biggest fear. I was one of them.\n\n# The idea\n\nSo I built a coach that listens while you rehearse. It follows you word by word, and as you learn each line, the words quietly fade away until you are speaking from memory.\n\n# Why it matters\n\nNobody should lose a competition because their mind went blank. The coach is patient, it never runs out of time, and it works in English, Malay and Mandarin."),
  tab("hook", "Opening hook", "# Opening hook\n\nRaise your hand if you have ever forgotten a line you knew by heart. Keep it up if it happened in front of people.\n\nThat moment is what this project is about."),
  tab("qa", "Q&A answers", "# How does it follow my voice?\n\nIt listens on the device and matches each word you say to the script, so it knows where you are even when you pause or skip.\n\n# What if I change the wording?\n\nYou choose word-for-word or meaning. In meaning mode, close paraphrases count as said.")
]; }
export function initialMessages(): Message[] { return [
  {role: "coach", text: "Good start. You said afternoon again where the script says morning.", bold: true},
  {role: "me", text: "I always mix those up when I’m nervous."},
  {role: "coach", text: "Picture the clock in the hall at nine. Say the first line three times, then run the whole Opening."},
  {role: "me", text: "Okay, going again from the top."},
]; }
