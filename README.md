# DrawNAsk

**Draw a question on any web page. An AI agent draws the answer back.**

Box a product in a shop, or paste a screenshot of your cart, and say *"Is it cheaper anywhere else online? Send it to my Telegram."* The agent finds the shops, opens their pages to read today's prices, picks the best one, and gives you a table with links. If you boxed several products, it marks the best value on your page. You see every step.

![The winner is marked on the page](screenshots/answer-on-the-page.png)

An LLM alone can't do this. It can't see your page, gets arithmetic wrong, doesn't know today's prices, can't draw on your page and can't send messages. The tools give it those abilities.

*The screenshots use a small test shop and scripted replies. Real runs are in [logs](logs).*

## Install
1. Download this repository. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `extension` folder.
2. Pin the DrawNAsk icon.
3. Open any shop page, click the icon, then **✨ Ask** on the toolbar. Under **Settings**:
   - **Gemini:** paste your API key and click **Save and load models**.
   - **Telegram (optional):** send `/newbot` to **@BotFather**, paste the token, open your new bot, press **Start**, send "hi", then click **Find my chat**.
   - **Web search:** works without a key. Click **Test connection** to check.

## Use
**With drawings**

1. On a shop page, click **● Draw & Record**, choose the Box tool, draw a box around one or more products (name, size and price inside) and say your question.
2. Click **✨ Ask**. The page opens with your boxes and your question. Correct the question if speech misheard something.
3. Click **▶ Ask the agent**.
4. Afterwards: open a shop with **Buy**, **Check prices again**, **Replay**, **Compare** with Gemini alone, or download the log.

**With a cart screenshot:** click **✨ Ask**, then paste the picture with Ctrl+V (or drop it, or choose the file). Gemini reads the items. Check the list, correct it if needed, and click **▶ Ask the agent**. Up to 5 products.

![Best price for each product in a cart](screenshots/cart-answer.png)

**Telegram:** you approve each message. If you prefer, switch on **Always send automatically** in Settings.

## Examples and the tools they use
| Question | Tools |
|---|---|
| Which is the best value? Is any of them cheaper anywhere else online? Mark the winner and send the result to my Telegram. | `read_my_drawings`, `find_offers`, `compare_prices`, `draw_answer`, `send_telegram` |
| Which one is the best value for money? Mark the winner on the page. | `read_my_drawings`, `compare_prices`, `draw_answer` |
| Find the best price for every item in my cart, with links. | `read_cart`, `find_offers`, `compare_prices` |
| Calculate the sum of the exponential values of the first 6 Fibonacci numbers. | `calculate` |

`find_offers` uses the web search of an MCP server.

The agent chooses the tools itself, so a run can differ. Each log lists the tools that were really used.

## How the loop works (`agent.js`)
```
Round 1: question                                       -> Gemini asks for a tool, we run it
Round 2: question + tool call + result                  -> Gemini asks for the next tool
Round 3: question + tool call + result + call + result  -> ... -> final answer
```
- Every round sends the whole history, because Gemini remembers nothing between calls. The page checks this after each run.
- Tool errors go back to Gemini as text, so it can correct itself.
- The loop stops after 10 rounds. In the last one, Gemini must answer with what it has.
- If Gemini is busy or the free limit per minute is reached, the page waits and asks again, at most twice. After another error, **Continue from this step** goes on with the same history.

![The agent at work](screenshots/agent-at-work.png)

## Why the answer stays the same (`offers.js`)
Gemini decides which steps to take. It never picks the winner. Plain code does that:
1. **Search:** fixed search texts find shop pages for the product.
2. **Match:** pages for another product or variant (decaf, gold, bundles) are left out, with the reason.
3. **Read:** the shop page opens in a background tab. A price counts when the page's data and the visible price agree, or when it is the one large price under the product name.
4. **Rank:** cheapest for the same size first. A better value in another size is shown separately.

A price that could not be read on the page today is marked **not confirmed** and never beats a confirmed one. The table, the Telegram message and the mark on the page all come from this one result. If Gemini's answer names another winner, it is sent back once to correct it; after that, the program's own words are used. Prices are kept for 30 minutes.

## The tools (`tools.js`)
| Tool | What it does | An error it can return |
|---|---|---|
| `read_my_drawings` | Text in each drawing and what you said about it. Adds a picture when there is no price in the text. | No drawing called Box-9. This recording has: Box-1, Box-2. |
| `read_cart` | The items of your cart, after you checked them | No cart is attached. |
| `find_offers` | Finds 1 to 5 products in online shops and reads today's price and size | 799 is the struck-out old price of Box-1. Use the other price. |
| `compare_prices` | Picks the winner: price, and price per 100 g, 100 ml or piece | Can't compare weight with volume: Box-1 is in kg, Box-2 is in l. |
| `calculate` | Exact arithmetic with a small calculator (no `eval`) | Can't read "g" in "265.50 / 250 g". Leave out units. |
| `draw_answer` | Marks the best of 2 or more drawings on your page | Nothing has been compared yet. Call compare_prices first. |
| `send_telegram` | Sends the list with links to your own chat, once per run | The user said no, so nothing was sent. Do not ask again. |
| `web_search_exa` | Web search from an MCP server, for facts that are not prices | The free web search limit is reached for now. |

The first seven are written for DrawNAsk. Each has a name, a description and an input schema with every field described. Inputs are checked with `validate.js` before a tool runs. Each call includes a "why", which the page shows. Gemini only gets the tools that fit the question.

The last one is not ours. `mcp.js` is a small MCP client: it says hello (`initialize`), asks which tools exist (`tools/list`) and runs one (`tools/call`). The server is [Exa](https://github.com/exa-labs/exa-mcp-server), `https://mcp.exa.ai/mcp`. If it is down, the agent says so and goes on.

**Where the numbers come from:** under the answer, every number is traced to the tool result that holds it. A number found nowhere is marked for you to check.

## Developer mode
The switch at the top adds the **Analyze** tab:
- **Step-by-step debugger:** stops before and after every Gemini call and every tool and shows the variables (history, tool input, result, tokens, winner). Look back and forward, or watch one path such as `history[2].parts[0]`. It also steps through a finished run.

![The debugger](screenshots/debugger.png)

- Time and tokens per round, the raw request and reply of every round, the MCP messages, and the event log.
- Downloads: the event log (.txt) and the whole page (.html).
- A tester for single tools, and opening saved logs.

## Files in `extension`
| File | What it does |
|---|---|
| `agent.js` | The loop, the Gemini call, the number check |
| `tools.js`, `validate.js` | The tools, and input checks |
| `offers.js` | Finding, reading and ranking prices |
| `cart.js` | Reading a cart screenshot |
| `mcp.js` | The MCP client |
| `ask.html`, `ask.css`, `ask-page.js`, `start.js`, `flow.js` | The Ask tab and the animation |
| `analyze.js`, `debug.js` | The Analyze tab and the debugger |
| `overlay.js`, `background.js`, `offscreen.*`, `speech.js`, `listen.*` | Drawing on pages, recording and live transcript |
| `studio.*`, `gemini*`, `session-*`, `tasks.js` | Side panel, and explaining a recording as JSON |

## Good to know
- Keys stay in this browser's extension storage. They are not in the code, the logs or the report.
- The text in your drawings, small pictures of them when needed, and your words go to Google's Gemini. A cart screenshot goes to Gemini too. Search queries go to Exa. Live transcript sends audio to Google's speech service.
- Free web search has a daily limit. You can add your own Exa key in Settings.
- To read prices, DrawNAsk opens shop pages in background tabs, muted, and closes them. It only reads, and it does not get around bot checks: a shop that blocks it is marked as such.
- Some shops show no price until you set your location there. Do that once in your browser, then click **Check prices again**.
- Prices do not include delivery. Check the shop page before you buy.

## Tests
In `tests`: `npm install`, then `npm run unit`, `npm run e2e` (Chromium with simulated Gemini and Telegram) `npm run live-search` or `npm run live-repeat` (the real search server, the same question 5 times).
