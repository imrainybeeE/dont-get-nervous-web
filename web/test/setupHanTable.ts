// The app awaits the Han reading table in Backend.open; tests that build Mandarin documents directly need it first too.
import { HanReading } from "../src/ScriptModel/MatchUnit.ts";
await HanReading.load();
