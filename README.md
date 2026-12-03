# Ludo Online

Web-based Ludo for 2–4 players. Made for phones (iPhone Safari), and it works on any screen size, portrait or landscape. Built with Node.js only, no packages to install.

## Hosting
The game runs as one Node web service, `node server.js`. The server reads its port from the `PORT` environment variable.

- **Render (free web service):** start command `node server.js`, no build step needed.
  - Pushing to the GitHub repo redeploys the game automatically.
  - The free plan goes to sleep after 15 minutes with no visitors. The first visit after that takes about a minute to load.
  - Games are kept in memory, so a redeploy or the service going to sleep ends any game in progress.
- **On this computer, same Wi-Fi:** double-click `start.bat` and open the `192.168.x.x:3000` address it shows.
- **On this computer, over the internet:** double-click `start-online.bat`. It uses a Cloudflare tunnel; install that once with `winget install --id Cloudflare.cloudflared`.

## How to play
- One player taps **Create a game**, picks a **dice mode**, and shares the link (or the 4-letter code). When everyone has joined, the host taps **Start game**.
- Tap the dice to roll, then tap a glowing token to move it.
- Standard rules:
  - A 6 brings a token out of its base and gives you another roll.
  - Three 6s in a row lose your turn.
  - Landing on an opponent sends their token back to base, unless the square has a star or is a start square. A capture also gives you another roll.
  - A token needs the exact roll to reach home.
- **Turn timer:** you get 20 seconds to roll, and another 20 seconds to pick a token. If time runs out, your turn is skipped.
  - When a player misses 3 turns in a row, the other players see a **Leave game** button.
  - A player who leaves gives up the game. The others keep playing, and if only one is left, that player wins.

## Auto-play
Tap **🤖 Auto-play** during a game and the server plays your turns for you. Before each roll or move it waits a random 1.0–3.0 seconds (in 0.1-second steps), so it looks like a person playing. It keeps going even if your phone locks.
- How it picks a token: capture if it can, then finish a token, then bring a token out of base, then move into the home lane or onto a safe square, then escape a token that's under threat. It also avoids moving onto a square right in front of an opponent.
- Tap the button again to take back control.
- Auto-play is private: only you see the 🤖 and the button turned on. Other players get no sign that it's on.

## Dice modes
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

To tune the modes, change the numbers in the `MODES` table at the top of `server.js`. In testing:
- In Balanced, a capture number comes up about 24% of the time instead of 17%.
- In Chaos, a capture number comes up about 58% of the time, and a 6 about 62% when you're stuck in base.
