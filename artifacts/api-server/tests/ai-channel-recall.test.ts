import assert from "node:assert/strict";
import { channelRecallMatches, extractChannelRecallTopic } from "../src/discord/ai-channel-recall.js";

const frenchRequest = "Dis-moi c’est dans quelle salon que j’ai parlé de webtoon s’il te plaît";
assert.equal(extractChannelRecallTopic(frenchRequest), "webtoon");
assert.equal(extractChannelRecallTopic("Which channel did I talk about GTA 6?"), "GTA 6");
assert.equal(extractChannelRecallTopic("Parle-moi de webtoon"), null);

assert.equal(channelRecallMatches("J’ai commencé à lire ce webtoon hier.", "webtoon"), true);
assert.equal(channelRecallMatches("J’ai commencé un nouveau manga hier.", "webtoon"), false);
assert.equal(channelRecallMatches("On parlait de GTA 6 et de sa date.", "GTA 6"), true);
assert.equal(channelRecallMatches("On parlait de GTA 5 et de sa date.", "GTA 6"), false);

console.log("AI channel recall parsing and matching tests passed.");
