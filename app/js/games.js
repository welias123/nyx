// Spieleliste für "Top 3 Spiele". Zahl = Steam-App-ID (für das Coverbild).
// Eigene Spiele kann man in der Suche trotzdem hinzufügen.
const RAW = `
Minecraft
Fortnite
Valorant
League of Legends
Counter-Strike 2|730
Grand Theft Auto V|271590
Grand Theft Auto VI
Roblox
Apex Legends|1172470
Call of Duty: Warzone
Call of Duty: Black Ops 6
Call of Duty: Modern Warfare III
Rocket League|252950
EA SPORTS FC 25|2669320
EA SPORTS FC 26
Rainbow Six Siege|359550
Overwatch 2|2357570
Dota 2|570
PUBG: Battlegrounds|578080
Rust|252490
Elden Ring|1245620
Red Dead Redemption 2|1174180
Cyberpunk 2077|1091500
The Witcher 3: Wild Hunt|292030
Baldur's Gate 3|1086940
Hogwarts Legacy|990080
Marvel Rivals|2767030
Black Myth: Wukong|2358720
Helldivers 2|553850
Palworld|1623730
Lethal Company|1966720
Content Warning|2881650
Phasmophobia|739630
Dead by Daylight|381210
Among Us|945360
Fall Guys|1097150
Stumble Guys|1677740
Terraria|105600
Stardew Valley|413150
Valheim|892970
Sea of Thieves|1172620
Destiny 2|1085660
Warframe|230410
Path of Exile|238960
Path of Exile 2
Diablo IV|2344520
Team Fortress 2|440
Garry's Mod|4000
Left 4 Dead 2|550
Portal 2|620
Hollow Knight|367520
Hollow Knight: Silksong
Hades|1145360
Hades II
Monster Hunter: World|582010
Monster Hunter Wilds|2246340
Dark Souls III|374320
Sekiro: Shadows Die Twice|814380
Lies of P|1627720
Armored Core VI|1888160
ARK: Survival Evolved|346110
DayZ|221100
Euro Truck Simulator 2|227300
Cities: Skylines|255710
Satisfactory|526870
Factorio|427520
RimWorld|294100
Don't Starve Together|322330
Deep Rock Galactic|548430
Raft|648800
The Forest|242760
Sons of the Forest|1326470
Subnautica|264710
No Man's Sky|275850
Naraka: Bladepoint|1203220
The Finals|2073850
War Thunder|236390
Paladins|444090
Smite|386360
Brawlhalla|291550
Unturned|304930
7 Days to Die|251570
Project Zomboid|108600
Squad|393380
Hell Let Loose|686810
Arma 3|107410
Escape from Tarkov
Hunt: Showdown|594650
Mortal Kombat 1|1971870
Tekken 8|1778820
Street Fighter 6|1364780
Persona 5 Royal|1687950
Final Fantasy XIV|39210
Final Fantasy VII Rebirth
Lost Ark|1599340
Battlefield 2042|1517290
Battlefield 6
Forza Horizon 5|1551360
Forza Horizon 4|1293830
It Takes Two|1426210
Split Fiction|2001120
A Way Out|1222700
Stray|1332010
Celeste|504230
Cuphead|268910
Undertale|391540
Slay the Spire|646570
Vampire Survivors|1794680
Balatro|2379780
Enshrouded|1203620
V Rising|1604030
Once Human|2139460
Starfield|1716740
Fallout 4|377160
Fallout 76|1151340
The Elder Scrolls V: Skyrim|489830
Detroit: Become Human|1222140
Resident Evil 4|2050650
Resident Evil Village|1196590
Dying Light|239140
Dying Light 2|534380
Ready or Not|1144200
DOOM Eternal|782330
Titanfall 2|1237970
Payday 2|218620
Payday 3|1272080
Golf With Your Friends|431240
Pummel Party|880940
Gang Beasts|285900
Human: Fall Flat|477160
Overcooked! 2|728880
Risk of Rain 2|632360
Grounded|962130
Chivalry 2|1824220
For Honor|304390
Geometry Dash|322170
God of War|1593500
God of War Ragnarök|2322010
Marvel's Spider-Man 2|2651280
Marvel's Spider-Man Remastered|1817070
Ghost of Tsushima|2215430
Ghost of Yōtei
The Last of Us Part I|1888930
Horizon Zero Dawn
Halo Infinite|1240440
Arc Raiders
Borderlands 4
Borderlands 3|397540
Clair Obscur: Expedition 33
Kingdom Come: Deliverance II
Assassin's Creed Shadows
Assassin's Creed Valhalla
Genshin Impact
Honkai: Star Rail
Zenless Zone Zero
Wuthering Waves
World of Warcraft
Hearthstone
StarCraft II
Teamfight Tactics
osu!
Clash Royale
Clash of Clans
Brawl Stars
Mobile Legends
PUBG Mobile
Free Fire
Pokémon GO
Pokémon Karmesin & Purpur
Pokémon Legenden: Z-A
The Legend of Zelda: Tears of the Kingdom
The Legend of Zelda: Breath of the Wild
Super Mario Odyssey
Mario Kart 8 Deluxe
Mario Kart World
Super Smash Bros. Ultimate
Animal Crossing: New Horizons
Splatoon 3
Bloodborne
Elden Ring Nightreign
Schedule I
R.E.P.O.
Peak
The Sims 4|1222670
Need for Speed Heat|1222680
Need for Speed Unbound|1846380
Gran Turismo 7
F1 25
NBA 2K25
Madden NFL 25
Dragon Ball: Sparking! Zero
Naruto Shippuden: Ultimate Ninja Storm 4|349040
Jujutsu Kaisen Cursed Clash
One Piece Odyssey
My Hero One's Justice 2
Brawlhalla
Fortnite Festival
Rocket Racing
`;

export const GAMES = [];
const seen = new Set();
for (const line of RAW.split('\n')) {
  const t = line.trim();
  if (!t) continue;
  const [name, appid] = t.split('|');
  if (seen.has(name.toLowerCase())) continue;
  seen.add(name.toLowerCase());
  GAMES.push({ name, appid: appid ? Number(appid) : null });
}

const byName = new Map(GAMES.map(g => [g.name.toLowerCase(), g]));
export const findGame = name => byName.get(String(name).toLowerCase()) || { name, appid: null };

export function gameCover(name) {
  const g = findGame(name);
  return g.appid ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/header.jpg` : null;
}
