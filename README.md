# Infection

A real-life co-op game played around a house with phones and QR codes. Everyone is on the same team, even the infected. Cure the disease before nobody healthy is left, and don't get voted out on the way.

The full rules are in [RULES.md](RULES.md).

## Running it

```
npm start          # http://localhost:3000
npm test           # rules checks and an end-to-end server check
npm run balance    # plays whole games with bots and prints win rates
```

No dependencies: plain Node.js 18+. ## Deploying on Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/MassimoPux/infection)

`render.yaml` has every setting: Node 22, the free plan and the Singapore region. There are no environment variables to add.

- Games are held in memory, so a restart or redeploy ends any game in progress. Don't push changes during a game.
- The free plan sleeps after 15 minutes without visitors, so the first load can be slow. Open phones keep it awake during a game.

## Setting up a game

1. Put out the Site QR cards, from Site 1 upwards. The standard game uses 10, and the host can choose 3 to 30 in the lobby. The host can also print them from the lobby.
2. The host names each site and picks where everyone meets for votes.
3. Everyone joins with the 4-digit code or the lobby QR code.
4. The host starts the game.

## Testing alone

Turn on **Debug mode** in the lobby. You can add bots, choose who starts infected, speed up the timers, pretend to scan sites, call any trial task, set anyone's level, hand out test kits, make a bot call a vote, and play as any bot.

## Files

- `game.js`: the rules engine. It holds every secret and decides what each phone may know.
- `group.js`: the four cure trial tasks.
- `server.js`: the web server, with live updates over Server-Sent Events.
- `public/`: the phone app.
- `test/`: rules, server and balance tests.

The standard numbers are in `SETTINGS` and `FIXED` at the top of `game.js`.
