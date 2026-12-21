// Spieleliste für "Top 3 Spiele". Nach dem | steht die Steam-App-ID oder direkt die Bild-URL (Cover).
// Eigene Spiele kann man in der Suche trotzdem hinzufügen.
const RAW = `
Minecraft|https://www.minecraft.net/content/dam/minecraftnet/franchise/logos/minecraft-creeper-face.jpg
Fortnite|https://cdn2.unrealengine.com/01-fnferal-35-10-egs-storeart-3840x2160-3840x2160-c56ceb497213.png?resize=1&w=480&h=270&quality=medium
Valorant|https://cdn2.unrealengine.com/egs-valorant-riotgames-g1a-02-1920x1080-580683fffe0f.jpg?resize=1&w=480&h=270&quality=medium
League of Legends|https://cmsassets.rgpub.io/sanity/images/dsfx7636/news/565197caf987af4e4da307df6e2b235a28714736-837x469.jpg?w=600&fm=jpg
Counter-Strike 2|730
Grand Theft Auto V|271590
Grand Theft Auto VI|https://upload.wikimedia.org/wikipedia/en/4/46/Grand_Theft_Auto_VI.png
Roblox|https://images.rbxcdn.com/5348266ea6c5e67b19d6a814cbbb70f6.jpg
Apex Legends|1172470
Call of Duty: Warzone|1962663
Call of Duty: Black Ops 6|https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4384550/836828b783fc1208664d6c3f9fe88e9abf060813/header.jpg
Call of Duty: Modern Warfare III|https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3595270/7d0f21912a075c33bbb5ea558100e187ceb234ac/header.jpg
Rocket League|252950
EA SPORTS FC 25|2669320
EA SPORTS FC 26|https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3405690/2d96aa1b06e453cd62dae9029d412f19e61932c3/header.jpg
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
Path of Exile 2|2694490
Diablo IV|2344520
Team Fortress 2|440
Garry's Mod|4000
Left 4 Dead 2|550
Portal 2|620
Hollow Knight|367520
Hollow Knight: Silksong|1030300
Hades|1145360
Hades II|1145350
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
Escape from Tarkov|https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3932890/4e3ee96a0776b20386d03290a7ad524d34d32d0e/header.jpg
Hunt: Showdown|594650
Mortal Kombat 1|1971870
Tekken 8|1778820
Street Fighter 6|1364780
Persona 5 Royal|1687950
Final Fantasy XIV|39210
Final Fantasy VII Rebirth|2909400
Lost Ark|1599340
Battlefield 2042|1517290
Battlefield 6|https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/2807960/c12d12ce3c7d217398d3fcad77427bfc9d57c570/header.jpg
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
Ghost of Yōtei|https://upload.wikimedia.org/wikipedia/en/1/18/Ghost_of_Y%C5%8Dtei_cover_art.png
The Last of Us Part I|1888930
Horizon Zero Dawn|https://upload.wikimedia.org/wikipedia/en/3/3e/Horizon_Zero_Dawn_cover_art.jpg
Halo Infinite|1240440
Arc Raiders|1808500
Borderlands 4|1285190
Borderlands 3|397540
Clair Obscur: Expedition 33|1903340
Kingdom Come: Deliverance II|1771300
Assassin's Creed Shadows|3159330
Assassin's Creed Valhalla|2208920
Genshin Impact|https://cdn2.unrealengine.com/egs-genshinimpact-cognospherepteltd-g1a-00-1920x1080-c4c86642bd9e.jpg?resize=1&w=480&h=270&quality=medium
Honkai: Star Rail|https://cdn2.unrealengine.com/2560x1440-en-2560x1440-f85ef416ad0f.jpg?resize=1&w=480&h=270&quality=medium
Zenless Zone Zero|https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4162040/7fbfc23ba3a4d9600cc9ad13a62e1e1c4d46e879/header_alt_assets_4.jpg
Wuthering Waves|https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3513350/e8eba9795ee09675873ba60232a7ddcc4f222ad9/header.jpg
World of Warcraft|https://blz-contentstack-images.akamaized.net/v3/assets/blt9c12f249ac15c7ec/bltb5a24e5ab1e2cfb0/6a88e3589b942efdb6f74110/wow-thumbnail-homepage.jpg
Hearthstone|https://d39zum0jwvcigt.cloudfront.net/_next/static/images/default-475d770302527dbab7708dca2af05afd.jpg
StarCraft II|https://blz-contentstack-images.akamaized.net/v3/assets/blt9c12f249ac15c7ec/bltbe2068a317e02d9f/6966bac0fb2fd910dbda4a26/og_image.webp
Teamfight Tactics|https://cmsassets.rgpub.io/sanity/images/dsfx7636/news_live/d63adacd93e313c1e61bbeb2eb37d8c4ca85848d-1920x1080.jpg?w=600&h=338&fit=crop&fm=jpg
osu!|https://thumb.wikimedia.org/wikipedia/commons/thumb/2/29/Osu%21_logo_2024.png/500px-Osu%21_logo_2024.png
Clash Royale|https://supercell.com/images/8654bffbaa77efb91243d3706b739c25/og_clashroyale.d235f90b.jpg
Clash of Clans|https://supercell.com/images/4c0ab0c1fb2958e72103f81632fee096/og_clashofclans.f3149338.jpg
Brawl Stars|https://supercell.com/_next/static/media/games_thumbnail_brawlstars.59dcf516.jpg
Mobile Legends|https://akmweb.youngjoygame.com/web/gms/image/c3d1596795b86dc26e5f1ef2d48c3dfd.jpg
PUBG Mobile|https://www.pubgmobile.com/images/event/home/share.jpg
Free Fire|https://play-lh.googleusercontent.com/pcsb/AEecphahcYvDOj9TY2n_Ow0PghMcPHDcOiya9n_yZAhusS4JmV60NpgnRx7omoGLwODEObmeX7WX2lsFvhIDBE-1bPysttMqviE=w460
Pokémon GO|https://lh3.googleusercontent.com/RyQzi0GT1DQpUc6X62nhd1R7pSRXfU4X4J3rA8qTakzh5yeYW9OPKIWEyyHo0wOmy3yHS5lVzYj0snN8ZRWYKX_oRgGXRqGW4Z8W
Pokémon Karmesin & Purpur|https://upload.wikimedia.org/wikipedia/en/0/00/Pok%C3%A9mon_Scarlet_and_Violet_banner.png
Pokémon Legenden: Z-A|https://upload.wikimedia.org/wikipedia/en/2/2d/Pokemon_Legends_Z-A_Key_Art_Logo.png
The Legend of Zelda: Tears of the Kingdom|https://upload.wikimedia.org/wikipedia/en/f/fb/The_Legend_of_Zelda_Tears_of_the_Kingdom_cover.jpg
The Legend of Zelda: Breath of the Wild|https://upload.wikimedia.org/wikipedia/en/c/c6/The_Legend_of_Zelda_Breath_of_the_Wild.jpg
Super Mario Odyssey|https://upload.wikimedia.org/wikipedia/en/8/8d/Super_Mario_Odyssey.jpg
Mario Kart 8 Deluxe|https://assets.nintendo.com/image/upload/c_fill,w_600/q_auto/f_auto/store/software/switch/70010000000153/de697f487a36d802dd9a5ff0341f717c8486221f2f1219b675af37aca63bc453
Mario Kart World|https://assets.nintendo.com/image/upload/c_fill,w_600/q_auto/f_auto/store/software/switch2/70010000095431/0485f410193ca12f92a2f615ea608bb437540f321bd05e464593c33fefa09bf2
Super Smash Bros. Ultimate|https://upload.wikimedia.org/wikipedia/en/5/50/Super_Smash_Bros._Ultimate.jpg
Animal Crossing: New Horizons|https://upload.wikimedia.org/wikipedia/en/1/1f/Animal_Crossing_New_Horizons.jpg
Splatoon 3|https://upload.wikimedia.org/wikipedia/en/4/4f/Splatoon.3.jpg
Bloodborne|https://upload.wikimedia.org/wikipedia/en/6/68/Bloodborne_Cover_Wallpaper.jpg
Elden Ring Nightreign|2622380
Schedule I|3164500
R.E.P.O.|3241660
Peak|https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3527290/31bac6b2eccf09b368f5e95ce510bae2baf3cfcd/header.jpg
The Sims 4|1222670
Need for Speed Heat|1222680
Need for Speed Unbound|1846380
Gran Turismo 7|https://upload.wikimedia.org/wikipedia/en/1/14/Gran_Turismo_7_cover_art.jpg
F1 25|https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3059520/76dc8ac45f1bd6dec26e04434ca1c8814e7bb330/header.jpg
NBA 2K25|https://upload.wikimedia.org/wikipedia/en/2/2f/NBA_2K25_cover_art.jpg
Madden NFL 25|2582560
Dragon Ball: Sparking! Zero|1790600
Naruto Shippuden: Ultimate Ninja Storm 4|349040
Jujutsu Kaisen Cursed Clash|1877020
One Piece Odyssey|814000
My Hero One's Justice 2|1058450
Brawlhalla|291550
Fortnite Festival|https://cdn2.unrealengine.com/01-fnferal-35-10-egs-storeart-3840x2160-3840x2160-c56ceb497213.png?resize=1&w=480&h=270&quality=medium
Rocket Racing|https://thumb.wikimedia.org/wikipedia/en/thumb/3/3d/Rocket_Racing_Artwork.png/500px-Rocket_Racing_Artwork.png
`;

export const GAMES = [];
const seen = new Set();
for (const line of RAW.split('\n')) {
  const t = line.trim();
  if (!t) continue;
  const [name, ref] = t.split('|');
  if (seen.has(name.toLowerCase())) continue;
  seen.add(name.toLowerCase());
  const isUrl = /^https:\/\//.test(ref || '');
  GAMES.push({ name, appid: ref && !isUrl ? Number(ref) : null, cover: isUrl ? ref : null });
}

const byName = new Map(GAMES.map(g => [g.name.toLowerCase(), g]));
export const findGame = name => byName.get(String(name).toLowerCase()) || { name, appid: null, cover: null };

export function gameCover(name) {
  const g = findGame(name);
  if (g.cover) return g.cover;
  return g.appid ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/header.jpg` : null;
}
