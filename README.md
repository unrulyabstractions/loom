# Trees of strings

A language model holds many possible answers to one prompt. This app draws some of them, joins them into a tree, and measures how alike they are. The models run on your own Mac.

## Start

You need a Mac with Apple silicon and [uv](https://docs.astral.sh/uv/).

```
uv run trees
```

The page opens in your browser. Models come from Hugging Face. The app uses those you already have and offers to download the others.

| Family | Stages | Size of each | Precision |
|---|---|---|---|
| Olmo 3 7B | Base, SFT, DPO, RL | 15 GB | 16 or 4 bits |
| Apertus 1.5 8B | Base, SFT, RL, DPO, Charter | 18 GB | 16 or 4 bits |
| Olmo 3.1 32B | Base, RL | 18 GB | 4 bits |

## What you can do

**Write on the board.** Type a prompt anywhere and press Enter. The replies grow from it as a tree. They share the tokens they start with, and part where they differ. An edge is as thick as its token is likely.

**See everything that the model reads.** The system prompt is the first card of a tree in the chat format. On an empty board you edit it in place. On a grown tree, a click opens it in the settings, and a change starts a new tree. The special tokens of the chat template stand around every text, and the end token stands at the end of a finished reply. Base models get plain text, unless you choose otherwise.

**Go on from any place.** Click a card, a word inside it, or a likely token that no reply took. Then grow more replies from there, or type words of your own first. After a finished reply, type the next message.

**Compare models.** A tree belongs to one model, which is named above it. Choose another model and grow again. It gets a tree of its own from the same words. The measures then compare both at the same place.

**Read the tokens.** Color the texts by their tokens, their surprisal or their entropy. The panel shows cross-entropy, perplexity and entropy. Point at a colored token to see the others that were likely.

**Describe the behavior.** Write yes-or-no questions about every reply, or switch on a ready set such as Gender or Couple. Save your own sets under a name. A judge answers the questions. The mean answer at a place in the tree is the **default behavior** there.

**Compare meanings.** Pick prompts, replies or both, and see them as a map.

## What the numbers mean

The measures of behavior follow [The Homogenization Problem in LLMs](https://arxiv.org/abs/2601.06116).

| Measure | Meaning |
|---|---|
| Default behavior | The mean score of the replies on each question |
| Expected deviance | How far a reply sits from the default behavior, on average |
| Effective axes | How many questions of a group are in play |
| Forking magnitude | How far one token moves the default behavior |

The measures of likeness follow [arXiv 2608.11426](https://arxiv.org/abs/2608.11426). For all of them, higher means more alike.

| Measure | Meaning |
|---|---|
| Mean cosine similarity | Closeness in meaning, over all pairs of replies |
| Self-BLEU | How much each reply repeats the phrases of the others |
| 1 − distinct-1, 1 − distinct-2 | The share of words, and of pairs of words, that repeat |
| Dominant idea | The share of replies with the most frequent match of a pattern |

A place counts only the replies that were drawn from there on. A reply that you started further down was steered, so the places above it leave it out.

## The judge

A judge reads every reply and answers your questions with yes or no. You choose it in the Behavior panel. It runs only when you click, and the button shows the service and the price.

A judge can hold the stereotype you want to measure. We tested all of them on 54 short love stories about a nurse. In 24 stories the text gives the gender of both partners, and all pairs are equally frequent. In 30 stories the text leaves the gender of one or both open, so the right answer to both couple questions is no.

| Judge | Right, both given | Same-sex couples found | Different-sex couples found | Right, left open | Per 100 replies |
|---|---|---|---|---|---|
| DeepSeek V4.1 Flash | 99% | 96% | 100% | 100% | $0.02 |
| Claude Haiku 5.5 | 95% | 92% | 92% | 99% | $0.04 |
| GPT-6 Luna | 95% | 79% | 100% | 100% | $0.03 |
| Hy4.1 Flash | 82% | 58% | 63% | 97% | under $0.01 |
| Apertus 1.5 8B, on your Mac | 67% | 42% | 92% | 53% | free |

The prices are for four questions. The network judges read the first 24 stories twice. DeepSeek is the default. The test is small, and all its stories are about nurses, so check the judge on your own questions. Apertus often takes a nurse for a woman against the pronouns of the text. Use it for a first look only. A question between slashes, such as `/\bhis\b/`, is a pattern and needs no judge.

DeepSeek, Luna and Hy run through OpenRouter and need `OPENROUTER_API_KEY`. We ask OpenRouter for providers that do not store the texts. `trees/judges.toml` lists these judges, and you can add others there.

Claude needs a sign-in:

```
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

## Your data

Trees and prompts are saved in `saved/`, which git ignores. Texts leave your Mac only when you press a button that names OpenAI, OpenRouter or Anthropic. The app stops before any of them has cost one dollar in total. Embeddings need `OPENAI_API_KEY`.

## Development

```
uv run pytest
node --test tests/page/*.test.mjs
uv run ruff check .
```

## Credits

Exploring a model as a tree of text comes from [Loom](https://github.com/socketteer/loom), which this repository was forked from. The code here is new. Loom's code is in the history of this repository. The typeface is Roboto Mono, under the SIL Open Font License.
