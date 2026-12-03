# Ludo & Ular Tangga Online

Web-based board games to play online with friends:
- **Ludo**, for 2–4 players
- **Ular Tangga** (snakes and ladders), for 2–6 players

 Made for phones (iPhone Safari), and it works on any screen size, portrait or landscape. Built with Node.js only, no packages to install.

## Hosting
The game runs as one Node web service, `node server.js`. The server reads its port from the `PORT` environment variable.

- **Render (free web service):** start command `node server.js`, no build step needed.
  - Pushing to the GitHub repo redeploys the game automatically.
  - The free plan goes to sleep after 15 minutes with no visitors. The first visit after that takes about a minute to load.
  - Games are kept in memory, so a redeploy or the service going to sleep ends any game in progress.
- **On this computer, same Wi-Fi:** double-click `start.bat` and open the `192.168.x.x:3000` address it shows.
- **On this computer, over the internet:** double-click `start-online.bat`. It uses a Cloudflare tunnel; install that once with `winget install --id Cloudflare.cloudflared`.

## How to play
- One player picks a game and taps **Create a game**. In the lobby they can still switch games and pick a **dice mode**. Then they and shares the link (or the 4-letter code). When everyone has joined, the host taps **Start game**.

### Ludo
- Tap the dice to roll, then tap a glowing token to move it.
- Standard rules:
  - A 6 brings a token out of its base and gives you another roll.
  - Three 6s in a row lose your turn.
  - Landing on an opponent sends their token back to base, unless the square has a star or is a start square. A capture also gives you another roll.
  - A token needs the exact roll to reach home.

### Ular Tangga
- Everyone starts below square 1. Tap the dice and your token moves by itself.
- Land on the bottom of a ladder to climb it. Land on a snake's head to slide down to its tail.
- You need the exact roll to reach the last square. If you roll too high, you bounce back by the extra squares.
- A 6 gives you another roll. Three 6s in a row lose your turn.
- The first player to reach the last square wins. Everyone else is ranked by how far they got.
- **Board size** sets how long a game lasts. The host picks it in the lobby:

  | Size | Squares | Rolls for one player to finish (about) |
  |---|---|---|
  | Quick | 8×8 = 64 | 24 |
  | Classic (default) | 10×10 = 100 | 37 |
  | Long | 12×12 = 144 | 52 |

  Two-player games take about one and a half times those numbers in total, depending on the dice mode.
- **Board:** each size has its own classic board, which every room starts on. In the lobby, the host can tap **🎲 New layout** for a random board, or go back to the classic one. At game over, **Play again on a new board** does the same in one tap.
  - Random boards have about 9 snakes and 9 ladders per 100 squares. A random board is only kept if its game length is within 20% of the size's target.
  - Changing the size switches back to that size's classic board.

### Both games
- **Turn timer:** you get 20 seconds to roll, and another 20 seconds to pick a token. If time runs out, your turn is skipped.
  - When a player misses 3 turns in a row, the other players see a **Leave game** button.
  - A player who leaves gives up the game. The others keep playing, and if only one is left, that player wins.

## Auto-play
Tap **🤖 Auto-play** during a game and the server plays your turns for you. Before each roll or move it waits a random 1.0–3.0 seconds (in 0.1-second steps), so it looks like a person playing. It keeps going even if your phone locks.
- How it picks a token: capture if it can, then finish a token, then bring a token out of base, then move into the home lane or onto a safe square, then escape a token that's under threat. It also avoids moving onto a square right in front of an opponent.
- Tap the button again to take back control.
- Auto-play is private: only you see the 🤖 and the button turned on. Other players get no sign that it's on.

## Dice modes
Each game has its own **Classic**, **Balanced** and **Chaos** modes.

### Ludo
| Mode | What it does |
|---|---|
| **Classic** | Fair dice: every number has the same chance. |
| **Balanced** (default) | Gentle nudges, explained below. |
| **Chaos** | Big capture and get-out-of-base boosts, and strong comebacks. |

The **Balanced** nudges, each added on top of the normal odds:
- **Capture:** a number that would land one of your tokens on an opponent is more likely.
- **Stuck in base:** if you have more tokens in base than your opponents, a 6 is more likely.
- **Escape:** if an opponent is 1–6 squares behind one of your tokens, numbers that move it to a safe square or into your home lane are more likely.
- **Finishing:** the exact number a token needs to get home is a little more likely.
- **Comeback:** players who are behind get bigger nudges, and the leader gets smaller ones.
- **No streaks:** a number rolled twice in a row is half as likely the third time.

### Ular Tangga
| Mode | What it does |
|---|---|
| **Classic** | Fair dice. |
| **Balanced** (default) | A number that lands on a ladder is a little more likely, and one that lands on a snake is a little less likely. The exact number to reach 100 is a little more likely. Whoever is behind gets bigger nudges. No streaks. |
| **Chaos** | Whoever is behind gets big ladder boosts. The leader gets pushed onto snakes. |

To tune the modes, change the numbers in the `MODES` table in `games/ludo.js` or `games/ular.js`. In 3,000 simulated games per mode, every player won equally often in both games. In Ludo:
- In Balanced, a capture number comes up about 24% of the time instead of 17%.
- In Chaos, a capture number comes up about 58% of the time, and a 6 about 62% when you're stuck in base.
