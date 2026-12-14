// Scrapwarden Bridge
// Complemento que instala Scrapwarden en Oxide/Carbon. Expone el inventario de los jugadores
// por RCON y envía a la consola los eventos que el panel analiza (antihack, reportes F7, impactos y muertes PvP).
// Las líneas de evento empiezan por "RPANEL|" seguidas de JSON; el panel las oculta de la consola.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Oxide.Core;
using Oxide.Core.Plugins;
using Oxide.Game.Rust.Cui;
using UnityEngine;

namespace Oxide.Plugins
{
    [Info("ScrapwardenBridge", "Scrapwarden", "1.21.0")]
    [Description("Puente entre Scrapwarden y el servidor: inventarios, equipos, mapa en vivo, vigilancia, rates, eventos y herramientas de staff")]
    public class ScrapwardenBridge : RustPlugin
    {
        private const string Prefix = "RPANEL|";
        private int _seq;

        // Moderación de chat (la configura el panel por RCON)
        private Regex _filter;
        private string _blockedMsg = "";
        private string _mutedMsg = "";
        private readonly Dictionary<string, float> _muted = new Dictionary<string, float>(); // steamid -> hasta (0 = indefinido)

        #region Eventos

        private void Emit(string type, Dictionary<string, object> data)
        {
            data["type"] = type;
            data["t"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            data["id"] = DateTime.UtcNow.Ticks.ToString() + "-" + (++_seq);
            Debug.Log(Prefix + JsonConvert.SerializeObject(data));
        }

        private static bool IsRealPlayer(BasePlayer p)
        {
            return p != null && !p.IsNpc && p.UserIDString.Length == 17 && p.UserIDString.StartsWith("7656");
        }

        private static string Pos(Vector3 v)
        {
            return $"{v.x:0} {v.y:0} {v.z:0}";
        }

        private static string WeaponOf(HitInfo info)
        {
            var item = info?.Weapon?.GetItem();
            if (item != null) return item.info.shortname;
            return info?.WeaponPrefab != null ? info.WeaponPrefab.ShortPrefabName : "desconocida";
        }

        // Infracciones detectadas por el antihack nativo de Rust (no se bloquea nada, solo se informa)
        private object OnPlayerViolation(BasePlayer player, AntiHackType type, float amount)
        {
            if (!IsRealPlayer(player)) return null;
            Emit("violation", new Dictionary<string, object>
            {
                ["steamid"] = player.UserIDString,
                ["name"] = player.displayName,
                ["kind"] = type.ToString(),
                ["amount"] = Math.Round(amount, 2),
                ["pos"] = Pos(player.transform.position),
            });
            return null;
        }

        // Conexión de un jugador (permite comprobar su perfil de Steam al momento)
        private void OnPlayerConnected(BasePlayer player)
        {
            if (!IsRealPlayer(player)) return;
            GgConnected(player);
            Emit("connect", new Dictionary<string, object>
            {
                ["steamid"] = player.UserIDString,
                ["name"] = player.displayName,
                ["ip"] = player.net?.connection?.ipaddress ?? "",
            });
        }

        // Reportes enviados por los jugadores con F7
        private void OnPlayerReported(BasePlayer reporter, string targetName, string targetId, string subject, string message, string type)
        {
            Emit("report", new Dictionary<string, object>
            {
                ["steamid"] = targetId,
                ["name"] = targetName,
                ["reporter"] = reporter != null ? reporter.UserIDString : "",
                ["reporterName"] = reporter != null ? reporter.displayName : "",
                ["subject"] = subject ?? "",
                ["message"] = message ?? "",
                ["kind"] = type ?? "",
            });
            NotifyStaffReport(targetName);
        }

        // Impactos de proyectil entre jugadores reales
        private void OnPlayerAttack(BasePlayer attacker, HitInfo info)
        {
            if (!IsRealPlayer(attacker) || info == null || !info.IsProjectile()) return;
            var victim = info.HitEntity as BasePlayer;
            if (!IsRealPlayer(victim) || victim == attacker) return;
            var distance = info.ProjectileDistance > 0 ? info.ProjectileDistance : Vector3.Distance(attacker.eyes.position, info.HitPositionWorld);
            Emit("hit", new Dictionary<string, object>
            {
                ["steamid"] = attacker.UserIDString,
                ["name"] = attacker.displayName,
                ["victim"] = victim.UserIDString,
                ["victimName"] = victim.displayName,
                ["headshot"] = info.isHeadshot,
                ["distance"] = Math.Round(distance, 1),
                ["weapon"] = WeaponOf(info),
            });
        }

        // Muertes de jugadores causadas por otro jugador
        private void OnPlayerDeath(BasePlayer player, HitInfo info)
        {
            GgOnDeath(player, info);
            var killer = info?.InitiatorPlayer;
            if (!IsRealPlayer(player) || !IsRealPlayer(killer) || killer == player) return;
            Emit("kill", new Dictionary<string, object>
            {
                ["steamid"] = killer.UserIDString,
                ["name"] = killer.displayName,
                ["victim"] = player.UserIDString,
                ["victimName"] = player.displayName,
                ["headshot"] = info.isHeadshot,
                ["distance"] = Math.Round(Vector3.Distance(killer.transform.position, player.transform.position), 1),
                ["weapon"] = WeaponOf(info),
            });
        }

        #endregion

        #region Inventario (solo consola del servidor / RCON)

        private static BasePlayer FindPlayer(string id)
        {
            ulong uid;
            if (!ulong.TryParse(id, out uid)) return null;
            return BasePlayer.FindByID(uid) ?? BasePlayer.FindSleeping(uid);
        }

        private static ItemContainer ContainerOf(BasePlayer p, string name)
        {
            switch (name)
            {
                case "main": return p.inventory.containerMain;
                case "belt": return p.inventory.containerBelt;
                case "wear": return p.inventory.containerWear;
                default: return null;
            }
        }

        private static object Dump(ItemContainer c)
        {
            if (c == null) return new { capacity = 0, items = new List<object>() };
            var items = c.itemList.Select(item => (object)new
            {
                slot = item.position,
                shortname = item.info.shortname,
                name = item.info.displayName.english,
                amount = item.amount,
                skin = item.skin,
                condition = item.hasCondition ? Math.Round(item.conditionNormalized, 3) : -1,
                ammo = (item.GetHeldEntity() as BaseProjectile)?.primaryMagazine?.contents ?? -1,
                mods = item.contents?.itemList?.Select(s => s.info.displayName.english).ToList(),
            }).ToList();
            return new { capacity = c.capacity, items };
        }

        private static string Reply(object o) { return JsonConvert.SerializeObject(o); }

        [ConsoleCommand("scrapwarden.ping")]
        private void CmdPing(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            arg.ReplyWith(Reply(new { ok = true, version = Version.ToString() }));
        }

        [ConsoleCommand("scrapwarden.inventory")]
        private void CmdInventory(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var p = FindPlayer(arg.GetString(0));
            if (p == null) { arg.ReplyWith(Reply(new { error = "player_not_found" })); return; }
            arg.ReplyWith(Reply(new
            {
                steamid = p.UserIDString,
                name = p.displayName,
                online = p.IsConnected,
                sleeping = p.IsSleeping(),
                dead = p.IsDead(),
                health = Math.Round(p.health, 1),
                position = Pos(p.transform.position),
                wear = Dump(p.inventory.containerWear),
                belt = Dump(p.inventory.containerBelt),
                main = Dump(p.inventory.containerMain),
            }));
        }

        [ConsoleCommand("scrapwarden.inventory.remove")]
        private void CmdRemove(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var p = FindPlayer(arg.GetString(0));
            if (p == null) { arg.ReplyWith(Reply(new { error = "player_not_found" })); return; }
            var c = ContainerOf(p, arg.GetString(1));
            var item = c?.GetSlot(arg.GetInt(2, -1));
            if (item == null) { arg.ReplyWith(Reply(new { error = "empty_slot" })); return; }
            var name = item.info.displayName.english;
            item.RemoveFromContainer();
            item.Remove();
            arg.ReplyWith(Reply(new { ok = true, removed = name }));
        }

        [ConsoleCommand("scrapwarden.inventory.clear")]
        private void CmdClear(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var p = FindPlayer(arg.GetString(0));
            if (p == null) { arg.ReplyWith(Reply(new { error = "player_not_found" })); return; }
            p.inventory.Strip();
            arg.ReplyWith(Reply(new { ok = true }));
        }

        #endregion

        #region Equipos y armarios

        // Catálogo de objetos del juego (para el selector de objetos del panel cuando el servidor está en otra máquina)
        [ConsoleCommand("scrapwarden.items")]
        private void CmdItems(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var items = ItemManager.itemList.Where(d => d != null && !d.hidden).Select(d => (object)new { s = d.shortname, n = d.displayName != null ? d.displayName.english : d.shortname, c = d.category.ToString(), st = d.stackable }).ToList();
            arg.ReplyWith(Reply(new { ok = true, items }));
        }

        [ConsoleCommand("scrapwarden.teams")]
        private void CmdTeams(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var teams = new List<object>();
            foreach (var team in RelationshipManager.ServerInstance.teams.Values)
            {
                if (team == null || team.members.Count == 0) continue;
                teams.Add(new
                {
                    id = team.teamID.ToString(),
                    leader = team.teamLeader.ToString(),
                    members = team.members.Select(m =>
                    {
                        var p = BasePlayer.FindByID(m) ?? BasePlayer.FindSleeping(m);
                        return (object)new { steamid = m.ToString(), name = p != null ? p.displayName : m.ToString(), online = p != null && p.IsConnected };
                    }).ToList(),
                });
            }
            // Armarios con dos o más jugadores autorizados
            var cupboards = new List<object>();
            foreach (var tc in BaseNetworkable.serverEntities.OfType<BuildingPrivlidge>())
            {
                var ids = new List<string>();
                foreach (var a in tc.authorizedPlayers)
                {
                    object o = a;
                    if (o is ulong u) ids.Add(u.ToString());
                }
                if (ids.Count < 2) continue;
                cupboards.Add(new { id = tc.net.ID.ToString(), pos = Pos(tc.transform.position), authed = ids });
            }
            arg.ReplyWith(Reply(new { teams, cupboards }));
        }

        #endregion

        #region Mapa en vivo

        private static byte[] mapCache;
        private static string mapCacheKey;
        private static int mapCacheW, mapCacheH;

        [ConsoleCommand("scrapwarden.map")]
        private void CmdMap(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            int width, height;
            Color background;
            // Valores por defecto de MapImageRenderer: 0,5 píxeles por metro y 500 PÍXELES de océano a cada lado
            const float scale = 0.5f;
            const int oceanMargin = 500;
            // El render tarda 1-3 s en el hilo principal: se guarda y solo se repite si cambia el mundo
            // o el panel lo pide con "scrapwarden.map refresh"
            var key = World.Seed + ":" + World.Size;
            var refresh = arg.Args != null && arg.Args.Any(a => a.ToString() == "refresh");
            byte[] bytes;
            if (!refresh && mapCache != null && mapCacheKey == key)
            {
                bytes = mapCache; width = mapCacheW; height = mapCacheH;
            }
            else
            {
                bytes = MapImageRenderer.Render(out width, out height, out background);
                if (bytes == null) { arg.ReplyWith(Reply(new { error = "map_render" })); return; }
                mapCache = bytes; mapCacheKey = key; mapCacheW = width; mapCacheH = height;
            }
            var monuments = TerrainMeta.Path != null
                ? TerrainMeta.Path.Monuments.Where(m => m != null && m.displayPhrase != null && !string.IsNullOrEmpty(m.displayPhrase.english))
                    .Select(m => (object)new { name = m.displayPhrase.english, prefab = m.name, x = Math.Round(m.transform.position.x), z = Math.Round(m.transform.position.z) }).ToList()
                : new List<object>();
            arg.ReplyWith(Reply(new
            {
                image = Convert.ToBase64String(bytes),
                width, height,
                scale, oceanMargin,
                paths = MapPaths(),
                worldSize = (int)World.Size,
                seed = (long)World.Seed,
                monuments,
            }));
        }

        // Rutas del mapa (carreteras, vías, ríos, tendido eléctrico) simplificadas: [x1,z1,x2,z2,…] por tramo
        private static List<int[]> Simplify(List<PathList> lists, float minStep)
        {
            var result = new List<int[]>();
            if (lists == null) return result;
            foreach (var pl in lists)
            {
                var pts = pl?.Path?.Points;
                if (pts == null || pts.Length < 2) continue;
                var flat = new List<int>();
                Vector3 last = pts[0];
                flat.Add((int)Math.Round(last.x)); flat.Add((int)Math.Round(last.z));
                for (int i = 1; i < pts.Length; i++)
                {
                    var p = pts[i];
                    if (i < pts.Length - 1 && (new Vector2(p.x - last.x, p.z - last.z)).sqrMagnitude < minStep * minStep) continue;
                    flat.Add((int)Math.Round(p.x)); flat.Add((int)Math.Round(p.z));
                    last = p;
                }
                if (flat.Count >= 4) result.Add(flat.ToArray());
            }
            return result;
        }

        private static object MapPaths()
        {
            var tp = TerrainMeta.Path;
            if (tp == null) return null;
            return new
            {
                roads = Simplify(tp.Roads, 15f),
                rails = Simplify(tp.Rails, 15f),
                rivers = Simplify(tp.Rivers, 20f),
                power = Simplify(tp.Powerlines, 25f),
            };
        }

        [ConsoleCommand("scrapwarden.positions")]
        private void CmdPositions(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            Func<BasePlayer, object> dump = p => new
            {
                steamid = p.UserIDString,
                name = p.displayName,
                x = Math.Round(p.transform.position.x, 1),
                z = Math.Round(p.transform.position.z, 1),
                rot = Math.Round(p.eyes != null ? p.eyes.rotation.eulerAngles.y : 0f),
                team = p.currentTeam.ToString(),
                health = Math.Round(p.health),
                dead = p.IsDead(),
            };
            var events = new List<object>();
            foreach (var e in BaseNetworkable.serverEntities.OfType<BaseEntity>())
            {
                string kind = null;
                if (e is CargoShip) kind = "cargo";
                else if (e is PatrolHelicopter) kind = "heli";
                else if (e is BradleyAPC) kind = "bradley";
                else if (e is CH47HelicopterAIController) kind = "chinook";
                if (kind == null) continue;
                events.Add(new { kind, x = Math.Round(e.transform.position.x), z = Math.Round(e.transform.position.z) });
            }
            arg.ReplyWith(Reply(new
            {
                players = BasePlayer.activePlayerList.Where(IsRealPlayer).Select(dump).ToList(),
                sleepers = BasePlayer.sleepingPlayerList.Where(IsRealPlayer).Select(dump).ToList(),
                events,
            }));
        }

        #endregion

        #region Chat

        private static string Normalize(string s)
        {
            var d = (s ?? "").ToLowerInvariant().Normalize(NormalizationForm.FormD);
            var sb = new StringBuilder(d.Length);
            foreach (var c in d) if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark) sb.Append(c);
            return sb.ToString();
        }

        // Bloquea mensajes de jugadores silenciados o con palabras del filtro antes de que se publiquen
        private object OnPlayerChat(BasePlayer player, string message, ConVar.Chat.ChatChannel channel)
        {
            if (!IsRealPlayer(player)) return null;
            float until;
            if (_muted.TryGetValue(player.UserIDString, out until))
            {
                if (until <= 0f || until > Time.realtimeSinceStartup)
                {
                    if (!string.IsNullOrEmpty(_mutedMsg)) player.ChatMessage(_mutedMsg);
                    return true;
                }
                _muted.Remove(player.UserIDString);
            }
            if (_filter == null) return null;
            var m = _filter.Match(Normalize(message));
            if (!m.Success) return null;
            if (!string.IsNullOrEmpty(_blockedMsg)) player.ChatMessage(_blockedMsg);
            Emit("chatblock", new Dictionary<string, object>
            {
                ["steamid"] = player.UserIDString,
                ["name"] = player.displayName,
                ["message"] = message,
                ["word"] = m.Groups.Count > 2 ? m.Groups[2].Value : m.Value.Trim(),
                ["channel"] = (int)channel,
            });
            return true;
        }

        private static string FromB64(string s)
        {
            try { return Encoding.UTF8.GetString(Convert.FromBase64String(s ?? "")); } catch { return ""; }
        }

        [ConsoleCommand("scrapwarden.chatfilter")]
        private void CmdChatFilter(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var cfg = JsonConvert.DeserializeObject<Dictionary<string, string>>(FromB64(arg.GetString(0))) ?? new Dictionary<string, string>();
            string pattern, msg, muted;
            cfg.TryGetValue("pattern", out pattern);
            cfg.TryGetValue("message", out msg);
            cfg.TryGetValue("mutedMessage", out muted);
            try { _filter = string.IsNullOrEmpty(pattern) ? null : new Regex(pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant); }
            catch { _filter = null; arg.ReplyWith(Reply(new { error = "bad_pattern" })); return; }
            _blockedMsg = msg ?? "";
            _mutedMsg = muted ?? "";
            arg.ReplyWith(Reply(new { ok = true }));
        }

        // scrapwarden.mute <steamid> <segundos>: 0 = indefinido, -1 = quitar
        [ConsoleCommand("scrapwarden.mute")]
        private void CmdMute(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var id = arg.GetString(0);
            var secs = arg.GetInt(1, 0);
            if (secs < 0) _muted.Remove(id);
            else _muted[id] = secs == 0 ? 0f : Time.realtimeSinceStartup + secs;
            arg.ReplyWith(Reply(new { ok = true }));
        }

        // scrapwarden.pm <steamid> <texto en base64>
        [ConsoleCommand("scrapwarden.pm")]
        private void CmdPm(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var p = FindPlayer(arg.GetString(0));
            if (p == null || !p.IsConnected) { arg.ReplyWith(Reply(new { error = "player_offline" })); return; }
            p.ChatMessage(FromB64(arg.GetString(1)));
            arg.ReplyWith(Reply(new { ok = true, name = p.displayName }));
        }

        #endregion

        #region Rates (multiplicadores) y eventos

        private class Rates
        {
            public float gather = 1f;
            public float pickup = 1f;
            public float quarry = 1f;
            public float craft = 1f;
        }

        private const string RatesFile = "ScrapwardenBridge_rates";
        private Rates _rates = new Rates();
        private readonly Dictionary<int, float> _bpTimes = new Dictionary<int, float>(); // itemid -> tiempo original

        private void OnServerInitialized()
        {
            try { _rates = Interface.Oxide.DataFileSystem.ReadObject<Rates>(RatesFile) ?? new Rates(); }
            catch { _rates = new Rates(); }
            ApplyCraft();
            LoadPve();
            LoadExtras();
            LoadEvents();
            LoadFriends();
            LoadQuests();
            LoadSkills();
            LoadGunGame();
        }

        private void Unload()
        {
            UnloadAdmin();
            foreach (var p in BasePlayer.activePlayerList) CuiHelper.DestroyUi(p, GgHud);
            foreach (var p in BasePlayer.activePlayerList) CuiHelper.DestroyUi(p, UiRoot);
            RestoreStacks();
            UnloadEvents();
            UnloadQuests();
            UnloadSkills();
            if (_exDirty) SaveExtrasData();
            // Deja los tiempos de crafteo como estaban
            foreach (var bp in ItemManager.bpList)
            {
                float orig;
                if (bp?.targetItem != null && _bpTimes.TryGetValue(bp.targetItem.itemid, out orig)) bp.time = orig;
            }
        }

        private void ApplyCraft()
        {
            foreach (var bp in ItemManager.bpList)
            {
                if (bp == null || bp.targetItem == null) continue;
                float orig;
                if (!_bpTimes.TryGetValue(bp.targetItem.itemid, out orig)) { orig = bp.time; _bpTimes[bp.targetItem.itemid] = orig; }
                bp.time = _rates.craft > 0f ? orig / _rates.craft : orig;
            }
        }

        private static void Scale(Item item, float mult)
        {
            if (item == null || Math.Abs(mult - 1f) < 0.001f) return;
            item.amount = Math.Max(1, (int)Math.Round(item.amount * mult));
        }

        // Árboles, piedras, menas y animales
        private void OnDispenserGather(ResourceDispenser dispenser, BaseEntity entity, Item item)
        {
            var p = entity as BasePlayer;
            if (p == null || !IsRealPlayer(p)) return;
            Scale(item, _rates.gather);
            SkGather(p, dispenser, item);
            QProgress(p, "gather", item.info.shortname, item.amount);
        }

        private void OnDispenserBonus(ResourceDispenser dispenser, BasePlayer player, Item item)
        {
            if (!IsRealPlayer(player)) return;
            Scale(item, _rates.gather);
            SkGather(player, dispenser, item);
            QProgress(player, "gather", item.info.shortname, item.amount);
        }

        // Objetos que se recogen del suelo (cáñamo, setas, piedras y madera sueltas…)
        private void OnCollectiblePickup(CollectibleEntity collectible, BasePlayer player)
        {
            if (collectible?.itemList == null || !IsRealPlayer(player)) return;
            foreach (var qa in collectible.itemList) if (qa.itemDef != null) QProgress(player, "gather", qa.itemDef.shortname, (int)(qa.amount * Math.Max(1f, _rates.pickup)));
            if (Math.Abs(_rates.pickup - 1f) < 0.001f) return;
            foreach (var ia in collectible.itemList)
                if (ia != null) ia.amount = Math.Max(1f, (float)Math.Round(ia.amount * _rates.pickup));
        }

        // Cultivos
        private void OnGrowableGathered(GrowableEntity plant, Item item, BasePlayer player)
        {
            Scale(item, _rates.pickup);
        }

        // Canteras, excavadora y cargas de prospección
        private void OnQuarryGather(MiningQuarry quarry, Item item) { Scale(item, _rates.quarry); }
        private void OnExcavatorGather(ExcavatorArm arm, Item item) { Scale(item, _rates.quarry); }
        private void OnSurveyGather(SurveyCharge survey, Item item) { Scale(item, _rates.quarry); }

        // scrapwarden.rates <json en base64>
        [ConsoleCommand("scrapwarden.rates")]
        private void CmdRates(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            Rates r;
            try { r = JsonConvert.DeserializeObject<Rates>(FromB64(arg.GetString(0))); } catch { r = null; }
            if (r == null) { arg.ReplyWith(Reply(new { error = "bad_rates" })); return; }
            Func<float, float> clamp = v => Mathf.Clamp(v, 0.1f, 100f);
            _rates = new Rates { gather = clamp(r.gather), pickup = clamp(r.pickup), quarry = clamp(r.quarry), craft = clamp(r.craft) };
            Interface.Oxide.DataFileSystem.WriteObject(RatesFile, _rates);
            ApplyCraft();
            arg.ReplyWith(Reply(new { ok = true, rates = _rates }));
        }

        private static readonly Dictionary<string, string> EventPrefabs = new Dictionary<string, string>
        {
            { "cargo", "assets/content/vehicles/boats/cargoship/cargoshiptest.prefab" },
            { "heli", "assets/prefabs/npc/patrol helicopter/patrolhelicopter.prefab" },
            { "airdrop", "assets/prefabs/npc/cargo plane/cargo_plane.prefab" },
            { "chinook", "assets/prefabs/npc/ch47/ch47scientists.entity.prefab" },
        };

        // scrapwarden.event <cargo|heli|airdrop|chinook>
        [ConsoleCommand("scrapwarden.event")]
        private void CmdEvent(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var type = arg.GetString(0);
            string prefab;
            if (!EventPrefabs.TryGetValue(type, out prefab)) { arg.ReplyWith(Reply(new { error = "bad_event" })); return; }
            var half = TerrainMeta.Size.x / 2f;
            var pos = Vector3.zero;
            if (type == "heli" || type == "chinook") pos = new Vector3(UnityEngine.Random.Range(-half, half) * 0.6f, 200f, half * 0.9f);
            var ent = GameManager.server.CreateEntity(prefab, pos, Quaternion.identity);
            if (ent == null) { arg.ReplyWith(Reply(new { error = "event_failed" })); return; }
            // El carguero necesita saber que es un evento para elegir su ruta por el mar
            if (type == "cargo") ent.SendMessage("TriggeredEventSpawn", SendMessageOptions.DontRequireReceiver);
            ent.Spawn();
            arg.ReplyWith(Reply(new { ok = true, type }));
        }

        #endregion
        #region Herramientas de staff en el juego (/staff)

        // Dos niveles por permiso: scrapwardenbridge.mod (moderador) y scrapwardenbridge.admin (todo). El panel los concede y
        // envía por RCON los tickets, las advertencias y los textos en el idioma elegido. Las sanciones las
        // ejecuta el panel (quedan en la ficha del jugador y en el registro de actividad).
        // Oxide exige que los permisos empiecen por el nombre del plugin
        private const string PermMod = "scrapwardenbridge.mod";
        private const string PermAdmin = "scrapwardenbridge.admin";
        private const string PermSkipQueue = "scrapwardenbridge.skipqueue";
        private const string UiRoot = "oxs.root";
        private const int PageSize = 12;

        private class StaffTicket { public int id; public string sid; public string name; public int n; public int r; public string subj; }
        private class StaffData
        {
            public Dictionary<string, string> t = new Dictionary<string, string>();
            public List<StaffTicket> tickets = new List<StaffTicket>();
            public Dictionary<string, int> warns = new Dictionary<string, int>();
        }
        private class StaffUi { public string tab = "players"; public int page; public string sel = ""; public string reason = ""; public string confirm = ""; public float confirmAt; }

        private StaffData _staff = new StaffData();
        private readonly Dictionary<ulong, StaffUi> _ui = new Dictionary<ulong, StaffUi>();

        // Textos de reserva si el panel aún no ha enviado los suyos
        private static readonly Dictionary<string, string> StaffFallback = new Dictionary<string, string>
        {
            { "adm.title", "ADMIN" }, { "adm.fly", "Fly (noclip)" }, { "adm.vanish", "Invisible" }, { "adm.god", "God mode" }, { "adm.marker", "Teleport to map marker" },
            { "adm.heal", "Heal me" }, { "adm.day", "Make it day" }, { "adm.night", "Make it night" }, { "adm.on", "ON" }, { "adm.off", "OFF" },
            { "adm.needRust", "Flying needs Rust admin rank: turn it on in the panel (In-game staff) and rejoin." }, { "adm.vanishOn", "You are invisible." },
            { "adm.vanishOff", "You are visible again." }, { "adm.badge", "INVISIBLE" }, { "adm.markerHint", "Place a marker on the map (G) to teleport there." },
            { "title", "SCRAPWARDEN STAFF" }, { "lvl.mod", "Moderator" }, { "lvl.admin", "Admin" }, { "tab.players", "Players" },
            { "tab.reports", "Reports ({n})" }, { "tab.world", "World" }, { "close", "Close" }, { "prev", "‹" }, { "next", "›" },
            { "pick", "Pick a player from the list" }, { "health", "Health" }, { "warns", "Warnings" }, { "team", "Team" },
            { "muted", "Muted" }, { "sleeping", "Sleeping" }, { "reason", "Reason (optional):" },
            { "a.tp", "Go to" }, { "a.bring", "Bring here" }, { "a.heal", "Heal" }, { "a.warn", "Warn" }, { "a.mute", "Mute 30 min" },
            { "a.unmute", "Unmute" }, { "a.kick", "Kick" }, { "a.tempban1", "Ban 1 day" }, { "a.tempban7", "Ban 7 days" }, { "a.ban", "Ban" },
            { "confirm", "Sure? Click again" }, { "noReports", "No pending reports" }, { "rep.line", "{n} reports · {r} players" },
            { "r.none", "Close" }, { "r.warn", "Warn + close" }, { "r.kick", "Kick + close" }, { "r.tempban", "Ban 1 d + close" },
            { "w.time", "Time" }, { "w.day", "Day" }, { "w.night", "Night" }, { "w.weather", "Weather" }, { "w.clear", "Clear" }, { "w.storm", "Storm" },
            { "w.events", "Events" }, { "w.cargo", "Cargo ship" }, { "w.heli", "Patrol heli" }, { "w.airdrop", "Airdrop" }, { "w.chinook", "Chinook" },
            { "sent", "<color=#5bb5a2>[Staff]</color> Sent to the panel…" }, { "noperm", "You do not have staff permissions." },
            { "offline", "That player is not on the server." }, { "notify", "<color=#e0a93b>[Staff]</color> New F7 report about {name}. Type /staff" },
            { "done.tp", "<color=#5bb5a2>[Staff]</color> Teleported to {name}." }, { "done.bring", "<color=#5bb5a2>[Staff]</color> {name} brought to you." },
            { "done.heal", "<color=#5bb5a2>[Staff]</color> {name} healed." },
        };

        private string T(string key)
        {
            string s;
            if (_staff.t != null && _staff.t.TryGetValue(key, out s) && !string.IsNullOrEmpty(s)) return s;
            return StaffFallback.TryGetValue(key, out s) ? s : key;
        }

        private void Init()
        {
            permission.RegisterPermission(PermMod, this);
            permission.RegisterPermission(PermAdmin, this);
            permission.RegisterPermission(PermSkipQueue, this);
            MigratePerm("scrapwarden.mod", PermMod); MigratePerm("scrapwarden.admin", PermAdmin); MigratePerm("scrapwarden.skipqueue", PermSkipQueue);
        }

        // Pasa a los nombres nuevos los permisos que se dieron con los antiguos (scrapwarden.*) y quita los antiguos
        private void MigratePerm(string old, string neu)
        {
            try
            {
                foreach (var g in permission.GetPermissionGroups(old) ?? new string[0]) { permission.GrantGroupPermission(g, neu, this); permission.RevokeGroupPermission(g, old); }
                foreach (var u in permission.GetPermissionUsers(old) ?? new string[0])
                {
                    var id = u.Split('(')[0].Trim();
                    if (id.Length == 0) continue;
                    permission.GrantUserPermission(id, neu, this); permission.RevokeUserPermission(id, old);
                }
            }
            catch (Exception e) { PrintWarning("Migración de permisos: " + e.Message); }
        }

        // Prioridad en la cola: quien tenga scrapwardenbridge.skipqueue (por ejemplo el grupo VIP) entra sin esperar.
        // No cambia el juego, así que vale también para servidores tipo vanilla.
        private object CanBypassQueue(Network.Connection connection)
        {
            if (connection != null && permission.UserHasPermission(connection.userid.ToString(), PermSkipQueue)) return true;
            return null;
        }

        private bool IsAdminStaff(BasePlayer p) { return p != null && permission.UserHasPermission(p.UserIDString, PermAdmin); }
        private bool IsStaff(BasePlayer p) { return p != null && (IsAdminStaff(p) || permission.UserHasPermission(p.UserIDString, PermMod)); }

        // Aviso a los moderadores conectados cuando llega un F7
        private void NotifyStaffReport(string targetName)
        {
            foreach (var p in BasePlayer.activePlayerList)
                if (IsStaff(p)) p.ChatMessage(T("notify").Replace("{name}", targetName ?? "?"));
        }

        // ---- Menú de admin en el juego (/admin): volar, invisible, modo dios, TP al marcador, curar, día/noche ----
        private class AdmState { public bool god, vanish, marker; }
        private readonly Dictionary<ulong, AdmState> _adm = new Dictionary<ulong, AdmState>();
        private const string AdmRoot = "swa.root", AdmBadge = "swa.badge";
        private bool CanAdmin(BasePlayer p) { return p != null && (p.IsAdmin || permission.UserHasPermission(p.UserIDString, PermAdmin)); }
        private AdmState Adm(BasePlayer p) { AdmState a; if (!_adm.TryGetValue(p.userID, out a)) { a = new AdmState(); _adm[p.userID] = a; } return a; }

        [ChatCommand("admin")]
        private void ChatAdmin(BasePlayer player, string command, string[] args)
        {
            if (!CanAdmin(player)) { player.ChatMessage(T("noperm")); return; }
            AdmDraw(player);
        }

        [ConsoleCommand("swa.ui")]
        private void CmdAdmUi(ConsoleSystem.Arg arg)
        {
            var p = arg.Player();
            if (!CanAdmin(p)) return;
            var st = Adm(p);
            switch (arg.GetString(0))
            {
                case "close": CuiHelper.DestroyUi(p, AdmRoot); return;
                case "fly":
                    if (!p.IsAdmin) { p.ChatMessage(T("adm.needRust")); break; }
                    CuiHelper.DestroyUi(p, AdmRoot); p.SendConsoleCommand("noclip"); return;
                case "god": st.god = !st.god; break;
                case "vanish": SetVanish(p, !st.vanish); break;
                case "marker": st.marker = !st.marker; if (st.marker) p.ChatMessage(T("adm.markerHint")); break;
                case "heal":
                    p.Heal(p.MaxHealth());
                    if (p.metabolism != null) { p.metabolism.calories.value = p.metabolism.calories.max; p.metabolism.hydration.value = p.metabolism.hydration.max; p.metabolism.bleeding.value = 0; p.metabolism.radiation_poison.value = 0; p.metabolism.isDirty = true; }
                    break;
                case "day": ConsoleSystem.Run(ConsoleSystem.Option.Server.Quiet(), "env.time 12"); break;
                case "night": ConsoleSystem.Run(ConsoleSystem.Option.Server.Quiet(), "env.time 0"); break;
            }
            AdmDraw(p);
        }

        private void AdmDraw(BasePlayer p)
        {
            var st = Adm(p);
            CuiHelper.DestroyUi(p, AdmRoot);
            var c = new CuiElementContainer();
            c.Add(new CuiPanel { Image = { Color = "0 0 0 0.35" }, RectTransform = { AnchorMin = "0 0", AnchorMax = "1 1" }, CursorEnabled = true }, "Overlay", AdmRoot);
            UiBox(c, AdmRoot, "swa.win", CBg, 0.36f, 0.25f, 0.64f, 0.75f);
            UiText(c, "swa.win", "<b>" + T("adm.title") + "</b>", 18, CText, TextAnchor.MiddleLeft, 0.06f, 0.89f, 0.7f, 0.97f);
            UiBtn(c, "swa.win", "✕", "swa.ui close", COxide, 0.86f, 0.9f, 0.95f, 0.965f, 14);
            Func<bool, string> state = on => "  <color=" + (on ? "#7fd1b9" : "#9aa4ad") + ">" + T(on ? "adm.on" : "adm.off") + "</color>";
            var rows = new List<KeyValuePair<string, string>>
            {
                new KeyValuePair<string, string>(T("adm.fly"), "fly"),
                new KeyValuePair<string, string>(T("adm.vanish") + state(st.vanish), "vanish"),
                new KeyValuePair<string, string>(T("adm.god") + state(st.god), "god"),
                new KeyValuePair<string, string>(T("adm.marker") + state(st.marker), "marker"),
                new KeyValuePair<string, string>(T("adm.heal"), "heal"),
            };
            for (var i = 0; i < rows.Count; i++)
            {
                float y1 = 0.85f - i * 0.12f, y0 = y1 - 0.1f;
                var on = (rows[i].Value == "vanish" && st.vanish) || (rows[i].Value == "god" && st.god) || (rows[i].Value == "marker" && st.marker);
                UiBtn(c, "swa.win", rows[i].Key, "swa.ui " + rows[i].Value, on ? CPatina : CSteel, 0.06f, y0, 0.94f, y1, 13);
            }
            UiBtn(c, "swa.win", T("adm.day"), "swa.ui day", CSteel, 0.06f, 0.06f, 0.49f, 0.15f, 13);
            UiBtn(c, "swa.win", T("adm.night"), "swa.ui night", CSteel, 0.51f, 0.06f, 0.94f, 0.15f, 13);
            CuiHelper.AddUi(p, c);
        }

        // Invisible: el resto de jugadores deja de recibir a este jugador por red; NPC, torretas y Bradley no lo atacan
        private void SetVanish(BasePlayer p, bool on)
        {
            Adm(p).vanish = on;
            p.limitNetworking = on;
            if (on)
            {
                var others = Network.Net.sv.connections.Where(cn => cn != null && cn.connected && cn.player != p).ToList();
                p.OnNetworkSubscribersLeave(others);
                p.GetHeldEntity()?.OnNetworkSubscribersLeave(others);
                var c = new CuiElementContainer();
                c.Add(new CuiPanel { Image = { Color = "0.24 0.42 0.4 0.85" }, RectTransform = { AnchorMin = "0.46 0.93", AnchorMax = "0.54 0.96" } }, "Hud", AdmBadge);
                UiText(c, AdmBadge, "<b>" + T("adm.badge") + "</b>", 11, CText, TextAnchor.MiddleCenter, 0f, 0f, 1f, 1f);
                CuiHelper.DestroyUi(p, AdmBadge); CuiHelper.AddUi(p, c);
            }
            else
            {
                p.SendNetworkUpdateImmediate();
                p.GetHeldEntity()?.SendNetworkUpdateImmediate();
                CuiHelper.DestroyUi(p, AdmBadge);
            }
            p.ChatMessage(T(on ? "adm.vanishOn" : "adm.vanishOff"));
        }
        private bool IsVanished(BaseEntity e) { var p = e as BasePlayer; AdmState a; return p != null && _adm.TryGetValue(p.userID, out a) && a.vanish; }
        private object CanBeTargeted(BaseCombatEntity target, MonoBehaviour turret) { return IsVanished(target) ? (object)false : null; }
        private object OnNpcTarget(BaseEntity npc, BaseEntity target) { return IsVanished(target) ? (object)true : null; }
        private object OnTurretTarget(AutoTurret turret, BaseCombatEntity target) { return IsVanished(target) ? (object)true : null; }
        private object CanBradleyApcTarget(BradleyAPC apc, BaseEntity target) { return IsVanished(target) ? (object)false : null; }

        private void OnMapMarkerAdded(BasePlayer player, ProtoBuf.MapNote note)
        {
            AdmState st;
            if (player == null || note == null || !_adm.TryGetValue(player.userID, out st) || !st.marker || !CanAdmin(player)) return;
            var pos = note.worldPosition;
            pos.y = Mathf.Max(TerrainMeta.HeightMap != null ? TerrainMeta.HeightMap.GetHeight(pos) : pos.y, 0f) + 1.5f;   // suelo, o la superficie si es mar
            player.Teleport(pos);
        }

        private void AdmDisconnect(BasePlayer p)
        {
            AdmState st;
            if (!_adm.TryGetValue(p.userID, out st)) return;
            if (st.vanish) { p.limitNetworking = false; }
            _adm.Remove(p.userID);
        }
        private void UnloadAdmin()
        {
            foreach (var p in BasePlayer.activePlayerList)
            {
                CuiHelper.DestroyUi(p, AdmRoot); CuiHelper.DestroyUi(p, AdmBadge); CuiHelper.DestroyUi(p, KitRoot);
                AdmState st; if (_adm.TryGetValue(p.userID, out st) && st.vanish) { p.limitNetworking = false; p.SendNetworkUpdateImmediate(); }
            }
        }

        [ChatCommand("staff")]
        private void ChatStaff(BasePlayer player, string command, string[] args)
        {
            if (!IsStaff(player)) { player.ChatMessage(T("noperm")); return; }
            StaffUi st;
            if (!_ui.TryGetValue(player.userID, out st)) { st = new StaffUi(); _ui[player.userID] = st; }
            DrawStaff(player);
        }

        // scrapwarden.staffdata <json en base64>: tickets, advertencias y textos que manda el panel
        [ConsoleCommand("scrapwarden.staffdata")]
        private void CmdStaffData(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            StaffData d;
            try { d = JsonConvert.DeserializeObject<StaffData>(FromB64(arg.GetString(0))); } catch { d = null; }
            if (d == null) { arg.ReplyWith(Reply(new { error = "bad_data" })); return; }
            _staff = d;
            foreach (var id in _ui.Keys.ToList())
            {
                var p = BasePlayer.FindByID(id);
                if (p != null && p.IsConnected && IsStaff(p)) DrawStaff(p); else _ui.Remove(id);
            }
            arg.ReplyWith(Reply(new { ok = true, open = _ui.Count }));
        }

        // Botones de la interfaz: scrapwarden.staff <close|tab|page|sel|reason|act|ticket|world> …
        [ConsoleCommand("scrapwarden.staff")]
        private void CmdStaffUi(ConsoleSystem.Arg arg)
        {
            var player = arg.Player();
            if (player == null) return;
            if (!IsStaff(player)) { CuiHelper.DestroyUi(player, UiRoot); _ui.Remove(player.userID); return; }
            StaffUi st;
            if (!_ui.TryGetValue(player.userID, out st)) { st = new StaffUi(); _ui[player.userID] = st; }
            var sub = arg.GetString(0);
            switch (sub)
            {
                case "close": CuiHelper.DestroyUi(player, UiRoot); _ui.Remove(player.userID); return;
                case "tab": st.tab = arg.GetString(1, "players"); st.confirm = ""; break;
                case "page": st.page = Math.Max(0, arg.GetInt(1, 0)); break;
                case "sel": st.sel = arg.GetString(1); st.confirm = ""; break;
                case "reason":
                    st.reason = arg.Args != null && arg.Args.Length > 1 ? string.Join(" ", arg.Args.Skip(1).Select(a => a.ToString()).ToArray()) : "";
                    if (st.reason.Length > 100) st.reason = st.reason.Substring(0, 100);
                    return; // no se redibuja para no perder el foco del campo
                case "act": StaffAct(player, st, arg.GetString(1), arg.GetString(2)); break;
                case "ticket": StaffTicketAct(player, st, arg.GetInt(1, 0), arg.GetString(2)); break;
                case "world": StaffWorld(player, arg.GetString(1)); break;
            }
            DrawStaff(player);
        }

        private static readonly HashSet<string> ModActs = new HashSet<string> { "tp", "warn", "mute", "unmute", "kick" };
        private static readonly HashSet<string> AdminActs = new HashSet<string> { "bring", "heal", "tempban1", "tempban7", "ban" };
        private static readonly HashSet<string> ConfirmActs = new HashSet<string> { "kick", "tempban1", "tempban7", "ban" };

        private bool NeedsConfirm(BasePlayer staff, StaffUi st, string key)
        {
            if (st.confirm == key && Time.realtimeSinceStartup - st.confirmAt < 6f) { st.confirm = ""; return false; }
            st.confirm = key; st.confirmAt = Time.realtimeSinceStartup;
            return true;
        }

        private void EmitStaff(BasePlayer staff, string action, string targetId, string targetName, Dictionary<string, object> extra = null)
        {
            var d = new Dictionary<string, object>
            {
                ["by"] = staff.UserIDString, ["byName"] = staff.displayName, ["level"] = IsAdminStaff(staff) ? "admin" : "mod",
                ["action"] = action, ["target"] = targetId ?? "", ["targetName"] = targetName ?? "",
            };
            if (extra != null) foreach (var kv in extra) d[kv.Key] = kv.Value;
            Emit("staffaction", d);
        }

        private void StaffAct(BasePlayer staff, StaffUi st, string action, string targetId)
        {
            if (!ModActs.Contains(action) && !AdminActs.Contains(action)) return;
            if (AdminActs.Contains(action) && !IsAdminStaff(staff)) return;
            var target = FindPlayer(targetId);
            if (target == null) { staff.ChatMessage(T("offline")); return; }
            if (ConfirmActs.Contains(action) && NeedsConfirm(staff, st, action + ":" + targetId)) return;
            var name = target.displayName;
            if (action == "tp")
            {
                staff.Teleport(target.transform.position + new Vector3(1.5f, 0.2f, 0f));
                staff.ChatMessage(T("done.tp").Replace("{name}", name));
                EmitStaff(staff, action, targetId, name, new Dictionary<string, object> { ["local"] = true });
                return;
            }
            if (action == "bring")
            {
                if (!target.IsConnected) { staff.ChatMessage(T("offline")); return; }
                target.Teleport(staff.transform.position + new Vector3(1.5f, 0.2f, 0f));
                staff.ChatMessage(T("done.bring").Replace("{name}", name));
                EmitStaff(staff, action, targetId, name, new Dictionary<string, object> { ["local"] = true });
                return;
            }
            if (action == "heal")
            {
                target.health = target.MaxHealth();
                if (target.metabolism != null)
                {
                    target.metabolism.bleeding.value = 0f;
                    target.metabolism.radiation_poison.value = 0f;
                    // Rust ya no expone SendChangesToClient: el metabolismo envía los cambios solo en su siguiente actualización
                }
                target.SendNetworkUpdate();
                staff.ChatMessage(T("done.heal").Replace("{name}", name));
                EmitStaff(staff, action, targetId, name, new Dictionary<string, object> { ["local"] = true });
                return;
            }
            // El resto lo ejecuta el panel
            EmitStaff(staff, action, targetId, name, new Dictionary<string, object> { ["reason"] = st.reason ?? "" });
            staff.ChatMessage(T("sent"));
        }

        private void StaffTicketAct(BasePlayer staff, StaffUi st, int ticket, string resolution)
        {
            var allowed = IsAdminStaff(staff) ? new[] { "none", "warn", "kick", "tempban" } : new[] { "none", "warn", "kick" };
            if (ticket <= 0 || !allowed.Contains(resolution)) return;
            var tk = _staff.tickets?.FirstOrDefault(x => x.id == ticket);
            if (resolution != "none" && NeedsConfirm(staff, st, "t" + ticket + resolution)) return;
            EmitStaff(staff, "ticket", tk?.sid ?? "", tk?.name ?? "", new Dictionary<string, object> { ["ticket"] = ticket, ["resolution"] = resolution, ["reason"] = st.reason ?? "" });
            staff.ChatMessage(T("sent"));
        }

        private void StaffWorld(BasePlayer staff, string what)
        {
            if (!IsAdminStaff(staff)) return;
            var ok = new[] { "day", "night", "clear", "storm", "cargo", "heli", "airdrop", "chinook" };
            if (!ok.Contains(what)) return;
            EmitStaff(staff, "world", "", "", new Dictionary<string, object> { ["what"] = what });
            staff.ChatMessage(T("sent"));
        }

        // ---------- Dibujo de la ventana ----------
        private const string CBg = "0.07 0.09 0.11 0.97", CPanel = "0.12 0.15 0.18 1", CRow = "0.16 0.19 0.23 1", CRowSel = "0.22 0.33 0.32 1";
        private const string CPatina = "0.27 0.55 0.49 1", COxide = "0.72 0.33 0.14 1", CAmber = "0.70 0.50 0.15 1", CSteel = "0.24 0.28 0.33 1";
        private const string CText = "0.92 0.93 0.94 1", CMuted = "0.58 0.63 0.67 1";

        private static string A(float x, float y) { return string.Format(CultureInfo.InvariantCulture, "{0:0.####} {1:0.####}", x, y); }

        private static void UiBox(CuiElementContainer c, string parent, string name, string color, float x0, float y0, float x1, float y1)
        {
            c.Add(new CuiPanel { Image = { Color = color }, RectTransform = { AnchorMin = A(x0, y0), AnchorMax = A(x1, y1) } }, parent, name);
        }
        private static void UiText(CuiElementContainer c, string parent, string text, int size, string color, TextAnchor align, float x0, float y0, float x1, float y1)
        {
            c.Add(new CuiLabel { Text = { Text = text ?? "", FontSize = size, Color = color, Align = align }, RectTransform = { AnchorMin = A(x0, y0), AnchorMax = A(x1, y1) } }, parent);
        }
        private static void UiBtn(CuiElementContainer c, string parent, string text, string cmd, string color, float x0, float y0, float x1, float y1, int size = 12)
        {
            c.Add(new CuiButton
            {
                Button = { Command = cmd, Color = color },
                Text = { Text = text ?? "", FontSize = size, Align = TextAnchor.MiddleCenter, Color = CText },
                RectTransform = { AnchorMin = A(x0, y0), AnchorMax = A(x1, y1) },
            }, parent);
        }

        private void DrawStaff(BasePlayer player)
        {
            StaffUi st;
            if (!_ui.TryGetValue(player.userID, out st)) return;
            var admin = IsAdminStaff(player);
            if (st.tab == "world" && !admin) st.tab = "players";
            var c = new CuiElementContainer();
            c.Add(new CuiPanel { Image = { Color = "0 0 0 0.55" }, RectTransform = { AnchorMin = "0 0", AnchorMax = "1 1" }, CursorEnabled = true }, "Overlay", UiRoot);
            UiBox(c, UiRoot, "oxs.win", CBg, 0.16f, 0.12f, 0.84f, 0.88f);

            // Cabecera y pestañas
            UiText(c, "oxs.win", T("title"), 20, CText, TextAnchor.MiddleLeft, 0.025f, 0.91f, 0.4f, 0.98f);
            UiText(c, "oxs.win", admin ? T("lvl.admin") : T("lvl.mod"), 12, admin ? "0.88 0.66 0.23 1" : "0.45 0.79 0.71 1", TextAnchor.MiddleLeft, 0.25f, 0.91f, 0.45f, 0.98f);
            UiBtn(c, "oxs.win", "✕  " + T("close"), "scrapwarden.staff close", CSteel, 0.86f, 0.925f, 0.975f, 0.97f);
            var tabs = new List<KeyValuePair<string, string>>
            {
                new KeyValuePair<string, string>("players", T("tab.players")),
                new KeyValuePair<string, string>("reports", T("tab.reports").Replace("{n}", (_staff.tickets?.Count ?? 0).ToString())),
            };
            if (admin) tabs.Add(new KeyValuePair<string, string>("world", T("tab.world")));
            for (var i = 0; i < tabs.Count; i++)
            {
                var x = 0.025f + i * 0.17f;
                UiBtn(c, "oxs.win", tabs[i].Value, "scrapwarden.staff tab " + tabs[i].Key, st.tab == tabs[i].Key ? CPatina : CPanel, x, 0.845f, x + 0.16f, 0.895f, 13);
            }

            if (st.tab == "reports") DrawReports(c, st, admin);
            else if (st.tab == "world") DrawWorld(c);
            else DrawPlayers(c, st, admin);

            CuiHelper.DestroyUi(player, UiRoot);
            CuiHelper.AddUi(player, c);
        }

        private void DrawPlayers(CuiElementContainer c, StaffUi st, bool admin)
        {
            UiBox(c, "oxs.win", "oxs.list", CPanel, 0.025f, 0.04f, 0.33f, 0.825f);
            var list = BasePlayer.activePlayerList.Where(IsRealPlayer).OrderBy(p => p.displayName, StringComparer.OrdinalIgnoreCase).ToList();
            var pages = Math.Max(1, (list.Count + PageSize - 1) / PageSize);
            if (st.page >= pages) st.page = pages - 1;
            var rowH = 0.86f / PageSize;
            var shown = list.Skip(st.page * PageSize).Take(PageSize).ToList();
            for (var i = 0; i < shown.Count; i++)
            {
                var p = shown[i];
                var y1 = 0.98f - i * rowH;
                int w;
                var warn = _staff.warns != null && _staff.warns.TryGetValue(p.UserIDString, out w) && w > 0 ? "  <color=#e0a93b>⚠" + w + "</color>" : "";
                UiBtn(c, "oxs.list", Clip(p.displayName, 22) + warn, "scrapwarden.staff sel " + p.UserIDString, p.UserIDString == st.sel ? CRowSel : CRow, 0.03f, y1 - rowH + 0.006f, 0.97f, y1, 12);
            }
            UiBtn(c, "oxs.list", T("prev"), "scrapwarden.staff page " + Math.Max(0, st.page - 1), CSteel, 0.03f, 0.015f, 0.2f, 0.09f);
            UiText(c, "oxs.list", (st.page + 1) + " / " + pages + "  ·  " + list.Count, 11, CMuted, TextAnchor.MiddleCenter, 0.2f, 0.015f, 0.8f, 0.09f);
            UiBtn(c, "oxs.list", T("next"), "scrapwarden.staff page " + Math.Min(pages - 1, st.page + 1), CSteel, 0.8f, 0.015f, 0.97f, 0.09f);

            UiBox(c, "oxs.win", "oxs.det", CPanel, 0.345f, 0.04f, 0.975f, 0.825f);
            var target = string.IsNullOrEmpty(st.sel) ? null : FindPlayer(st.sel);
            if (target == null) { UiText(c, "oxs.det", T("pick"), 14, CMuted, TextAnchor.MiddleCenter, 0f, 0f, 1f, 1f); return; }

            UiText(c, "oxs.det", target.displayName, 18, CText, TextAnchor.MiddleLeft, 0.04f, 0.88f, 0.96f, 0.97f);
            int warns;
            _staff.warns.TryGetValue(target.UserIDString, out warns);
            var info = target.UserIDString + "   ·   " + T("health") + " " + Mathf.RoundToInt(target.health) +
                       "   ·   " + T("warns") + " " + warns + "   ·   " + T("team") + " " + (target.Team?.members.Count ?? 1) +
                       (_muted.ContainsKey(target.UserIDString) ? "   ·   <color=#e0a93b>" + T("muted") + "</color>" : "") +
                       (target.IsSleeping() ? "   ·   " + T("sleeping") : "");
            UiText(c, "oxs.det", info, 11, CMuted, TextAnchor.MiddleLeft, 0.04f, 0.8f, 0.96f, 0.88f);

            // Motivo (se usa en advertencias, silencios, expulsiones y baneos)
            UiText(c, "oxs.det", T("reason"), 11, CMuted, TextAnchor.MiddleLeft, 0.04f, 0.71f, 0.3f, 0.77f);
            UiBox(c, "oxs.det", "oxs.reason", "0.05 0.06 0.07 1", 0.3f, 0.705f, 0.96f, 0.775f);
            c.Add(new CuiElement
            {
                Parent = "oxs.reason",
                Components =
                {
                    new CuiInputFieldComponent { Text = st.reason ?? "", FontSize = 12, Align = TextAnchor.MiddleLeft, Color = CText, CharsLimit = 100, Command = "scrapwarden.staff reason" },
                    new CuiRectTransformComponent { AnchorMin = "0.02 0", AnchorMax = "0.98 1" },
                },
            });

            var acts = new List<string[]>
            {
                new[] { "tp", CSteel }, new[] { "warn", CAmber }, new[] { "mute", CAmber }, new[] { "unmute", CSteel }, new[] { "kick", COxide },
            };
            if (admin) acts.AddRange(new List<string[]> { new[] { "bring", CSteel }, new[] { "heal", CPatina }, new[] { "tempban1", COxide }, new[] { "tempban7", COxide }, new[] { "ban", "0.62 0.18 0.14 1" } });
            for (var i = 0; i < acts.Count; i++)
            {
                var col = i % 3; var row = i / 3;
                var x0 = 0.04f + col * 0.31f; var y1 = 0.64f - row * 0.13f;
                var key = acts[i][0] + ":" + target.UserIDString;
                var label = st.confirm == key ? T("confirm") : T("a." + acts[i][0]);
                UiBtn(c, "oxs.det", label, "scrapwarden.staff act " + acts[i][0] + " " + target.UserIDString, st.confirm == key ? "0.62 0.18 0.14 1" : acts[i][1], x0, y1 - 0.1f, x0 + 0.29f, y1, 13);
            }
        }

        private void DrawReports(CuiElementContainer c, StaffUi st, bool admin)
        {
            UiBox(c, "oxs.win", "oxs.rep", CPanel, 0.025f, 0.04f, 0.975f, 0.825f);
            var items = (_staff.tickets ?? new List<StaffTicket>()).Take(8).ToList();
            if (items.Count == 0) { UiText(c, "oxs.rep", T("noReports"), 14, CMuted, TextAnchor.MiddleCenter, 0f, 0f, 1f, 1f); return; }
            var rowH = 0.96f / 8f;
            var res = admin ? new[] { "none", "warn", "kick", "tempban" } : new[] { "none", "warn", "kick" };
            for (var i = 0; i < items.Count; i++)
            {
                var tk = items[i];
                var y1 = 0.98f - i * rowH; var y0 = y1 - rowH + 0.01f;
                var row = "oxs.r" + i;
                UiBox(c, "oxs.rep", row, CRow, 0.015f, y0, 0.985f, y1);
                UiText(c, row, "#" + tk.id + "  <b>" + Clip(tk.name, 24) + "</b>", 13, CText, TextAnchor.MiddleLeft, 0.015f, 0.5f, 0.41f, 1f);
                UiText(c, row, T("rep.line").Replace("{n}", tk.n.ToString()).Replace("{r}", tk.r.ToString()) + "  ·  " + Clip(tk.subj, 28), 11, tk.r > 1 ? "0.91 0.52 0.30 1" : CMuted, TextAnchor.MiddleLeft, 0.015f, 0f, 0.41f, 0.5f);
                UiBtn(c, row, T("a.tp"), "scrapwarden.staff act tp " + tk.sid, CSteel, 0.42f, 0.18f, 0.5f, 0.82f, 11);
                for (var j = 0; j < res.Length; j++)
                {
                    var x0 = 0.51f + j * 0.12f;
                    var key = "t" + tk.id + res[j];
                    UiBtn(c, row, st.confirm == key ? T("confirm") : T("r." + res[j]), "scrapwarden.staff ticket " + tk.id + " " + res[j],
                        st.confirm == key ? "0.62 0.18 0.14 1" : res[j] == "none" ? CPatina : res[j] == "warn" ? CAmber : COxide, x0, 0.18f, x0 + 0.115f, 0.82f, 11);
                }
            }
        }

        private void DrawWorld(CuiElementContainer c)
        {
            UiBox(c, "oxs.win", "oxs.wld", CPanel, 0.025f, 0.04f, 0.975f, 0.825f);
            var groups = new[]
            {
                new[] { "w.time", "day", "night" },
                new[] { "w.weather", "clear", "storm" },
                new[] { "w.events", "cargo", "heli", "airdrop", "chinook" },
            };
            for (var g = 0; g < groups.Length; g++)
            {
                var y1 = 0.92f - g * 0.3f;
                UiText(c, "oxs.wld", T(groups[g][0]), 14, CMuted, TextAnchor.MiddleLeft, 0.03f, y1 - 0.08f, 0.5f, y1);
                for (var i = 1; i < groups[g].Length; i++)
                {
                    var x0 = 0.03f + (i - 1) * 0.235f;
                    UiBtn(c, "oxs.wld", T("w." + groups[g][i]), "scrapwarden.staff world " + groups[g][i], g == 2 ? COxide : CSteel, x0, y1 - 0.22f, x0 + 0.22f, y1 - 0.1f, 14);
                }
            }
        }

        private static string Clip(string s, int n) { s = s ?? ""; return s.Length <= n ? s : s.Substring(0, n - 1) + "…"; }

        private void OnPlayerDisconnected(BasePlayer player, string reason) { if (player != null) { AdmDisconnect(player); _ui.Remove(player.userID); _qUi.Remove(player.userID); _skUi.Remove(player.userID); _skCraftSeen.Remove(player.userID); } }

        #endregion

    
        #region Estructuras (CopyPaste)
        // El panel pega estructuras guardadas con CopyPaste en una posición del mapa, sin estar en el juego.
        // Se apuntan las entidades de cada pegada (hook OnPasteFinished) para poder deshacerla.

        [PluginReference] private Plugin CopyPaste;

        private class PasteRecord
        {
            public int id;
            public string file;
            public float x, z, rot;
            public long at;
            public List<ulong> ents = new List<ulong>();
        }
        private class PasteData { public int next = 1; public List<PasteRecord> items = new List<PasteRecord>(); }
        private const string PasteFile = "ScrapwardenBridge_pastes";
        private static readonly Regex PasteName = new Regex(@"^[A-Za-z0-9_.\-]{1,64}$");
        private PasteData _pastes;
        private PasteRecord _pendingPaste;

        private PasteData Pastes()
        {
            if (_pastes != null) return _pastes;
            try { _pastes = Interface.Oxide.DataFileSystem.ReadObject<PasteData>(PasteFile); } catch { _pastes = null; }
            if (_pastes == null) _pastes = new PasteData();
            return _pastes;
        }
        private void SavePastes() { Interface.Oxide.DataFileSystem.WriteObject(PasteFile, Pastes()); }
        private bool HasCopyPaste() { return CopyPaste != null && CopyPaste.IsLoaded; }

        private int Alive(PasteRecord r)
        {
            var n = 0;
            foreach (var nid in r.ents)
            {
                var e = BaseNetworkable.serverEntities.Find(new NetworkableId(nid));
                if (e != null && !e.IsDestroyed) n++;
            }
            return n;
        }

        [ConsoleCommand("scrapwarden.paste")]
        private void CmdPaste(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            if (!HasCopyPaste()) { arg.ReplyWith(Reply(new { error = "copypaste_missing" })); return; }
            var file = arg.GetString(0);
            if (!PasteName.IsMatch(file)) { arg.ReplyWith(Reply(new { error = "bad_name" })); return; }
            float x = arg.GetFloat(1), z = arg.GetFloat(2), rot = arg.GetFloat(3), lift = arg.GetFloat(4);
            var half = World.Size / 2f;
            if (Mathf.Abs(x) > half || Mathf.Abs(z) > half) { arg.ReplyWith(Reply(new { error = "out_of_map" })); return; }
            var flat = new Vector3(x, 0f, z);
            var y = Mathf.Max(TerrainMeta.HeightMap.GetHeight(flat), TerrainMeta.WaterMap.GetHeight(flat)) + lift;
            var extra = new List<string>();
            if (arg.Args != null) for (var i = 5; i < arg.Args.Length; i++) extra.Add(arg.Args[i].ToString());
            var rec = new PasteRecord { id = Pastes().next, file = file, x = x, z = z, rot = rot, at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
            _pendingPaste = rec;
            object res;
            try { res = CopyPaste.Call("TryPasteFromVector3", new Vector3(x, y, z), rot * Mathf.Deg2Rad, file, extra.ToArray()); }
            catch (Exception e) { res = e.Message; }
            if (res is string)
            {
                _pendingPaste = null;
                arg.ReplyWith(Reply(new { error = "copypaste", message = (string)res }));
                return;
            }
            Pastes().next++;
            Pastes().items.Add(rec);
            while (Pastes().items.Count > 50) Pastes().items.RemoveAt(0);
            SavePastes();
            arg.ReplyWith(Reply(new { ok = true, id = rec.id, y }));
        }

        // CopyPaste avisa al terminar (pega por tandas, puede tardar unos segundos)
        private void OnPasteFinished(List<BaseEntity> ents, string filename)
        {
            var rec = _pendingPaste;
            if (rec == null || ents == null) return;
            if (!string.IsNullOrEmpty(filename) && filename != rec.file && !filename.EndsWith("/" + rec.file)) return;
            _pendingPaste = null;
            foreach (var e in ents) if (e != null && e.net != null) rec.ents.Add(e.net.ID.Value);
            SavePastes();
            Debug.Log(Prefix + Reply(new { type = "paste", id = rec.id, file = rec.file, count = rec.ents.Count }));
        }

        [ConsoleCommand("scrapwarden.paste.undo")]
        private void CmdPasteUndo(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var id = arg.GetInt(0);
            var rec = Pastes().items.FirstOrDefault(r => r.id == id);
            if (rec == null) { arg.ReplyWith(Reply(new { error = "not_found" })); return; }
            var killed = 0;
            foreach (var nid in rec.ents)
            {
                var e = BaseNetworkable.serverEntities.Find(new NetworkableId(nid)) as BaseEntity;
                if (e != null && !e.IsDestroyed) { e.Kill(); killed++; }
            }
            Pastes().items.Remove(rec);
            SavePastes();
            arg.ReplyWith(Reply(new { ok = true, killed }));
        }

        [ConsoleCommand("scrapwarden.paste.history")]
        private void CmdPasteHistory(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var items = Pastes().items.AsEnumerable().Reverse().Select(r => new { r.id, r.file, r.x, r.z, r.rot, r.at, count = r.ents.Count, alive = Alive(r) }).ToList();
            arg.ReplyWith(Reply(new { copypaste = HasCopyPaste(), version = HasCopyPaste() ? CopyPaste.Version.ToString() : null, items }));
        }

        // Mapa nuevo (wipe): las entidades apuntadas ya no existen
        private void OnNewSave(string filename)
        {
            // Al wipear: casas, usos de kits y esperas se borran (las bases ya no existen)
            _exd = new ExtrasData(); SaveExtrasData();
            foreach (var qp in _qd.players.Values) { qp.active.Clear(); qp.looted.Clear(); }
            if (_sk.resetOnWipe) { _skd = new SkillsData(); _skDirty = true; }
            _qDirty = true;
            Pastes().items.Clear();
            SavePastes();
        }

        #endregion


        #region PvE (reglas de daño y zonas PvP)

        private class PveZone { public string name; public float x; public float z; public float r; }
        private class PveConfig
        {
            public bool enabled = false;
            public bool players = true;      // bloquear daño entre jugadores
            public bool buildings = true;    // bloquear daño a bases y objetos de otros
            public bool sleepers = true;     // proteger también a los que duermen
            public bool traps = true;        // torretas y trampas de un jugador no dañan a otros jugadores
            public bool heliBases = false;   // el helicóptero no daña bases
            public string msg = "";          // aviso al atacante (vacío = sin aviso)
            public List<PveZone> zones = new List<PveZone>();
        }

        private const string PveFile = "ScrapwardenBridge_pve";
        private PveConfig _pve = new PveConfig();
        private readonly Dictionary<ulong, float> _pveWarned = new Dictionary<ulong, float>();

        private void LoadPve()
        {
            try { _pve = Interface.Oxide.DataFileSystem.ReadObject<PveConfig>(PveFile) ?? new PveConfig(); }
            catch { _pve = new PveConfig(); }
            if (_pve.zones == null) _pve.zones = new List<PveZone>();
        }

        private bool InPvpZone(Vector3 a, Vector3 b)
        {
            foreach (var z in _pve.zones)
            {
                var r2 = z.r * z.r;
                var da = (a.x - z.x) * (a.x - z.x) + (a.z - z.z) * (a.z - z.z);
                var db = (b.x - z.x) * (b.x - z.x) + (b.z - z.z) * (b.z - z.z);
                if (da <= r2 && db <= r2) return true;
            }
            return false;
        }

        private static bool SameTeam(ulong a, ulong b)
        {
            if (a == b) return true;
            var t = RelationshipManager.ServerInstance?.FindPlayersTeam(a);
            return t != null && t.members.Contains(b);
        }

        private bool CanTouch(BasePlayer attacker, BaseEntity ent)
        {
            if (ent.OwnerID == 0UL || SameTeam(attacker.userID, ent.OwnerID)) return true;
            var priv = ent.GetBuildingPrivilege();
            return priv != null && priv.IsAuthed(attacker);
        }

        private object Block(BasePlayer attacker, HitInfo info)
        {
            if (info != null) { info.damageTypes.ScaleAll(0f); info.DoHitEffects = false; }
            if (attacker != null && !string.IsNullOrEmpty(_pve.msg))
            {
                float last;
                if (!_pveWarned.TryGetValue(attacker.userID, out last) || Time.realtimeSinceStartup - last > 10f)
                {
                    _pveWarned[attacker.userID] = Time.realtimeSinceStartup;
                    attacker.ChatMessage(_pve.msg);
                }
            }
            return true;
        }

        private object OnEntityTakeDamage(BaseCombatEntity entity, HitInfo info)
        {
            var vp = entity as BasePlayer; AdmState gs;
            if (vp != null && _adm.TryGetValue(vp.userID, out gs) && gs.god) return true;   // modo dios del menú de admin
            SkTakeDamage(entity, info);
            var evBlock = EventsTakeDamage(entity, info);
            if (evBlock != null) return evBlock;
            return PveTakeDamage(entity, info);
        }

        private object PveTakeDamage(BaseCombatEntity entity, HitInfo info)
        {
            if (!_pve.enabled || entity == null || info == null || GgOn()) return null;   // el Gun Game es PvP
            var init = info.Initiator;

            // El helicóptero contra bases
            if (_pve.heliBases && init is PatrolHelicopter && entity.OwnerID != 0UL && !(entity is BasePlayer)) return Block(null, info);

            var attacker = info.InitiatorPlayer;
            if (attacker == null && init != null && init.creatorEntity is BasePlayer) attacker = (BasePlayer)init.creatorEntity; // fuego, explosivos
            bool fromTrap = false;
            if (attacker == null && init != null && init.OwnerID != 0UL && !(init is BasePlayer))
            {
                if (!_pve.traps) return null;
                fromTrap = true;
            }
            if (attacker != null && !IsRealPlayer(attacker)) return null; // NPC: daño normal

            var victimPlayer = entity as BasePlayer;
            if (victimPlayer != null)
            {
                if (!IsRealPlayer(victimPlayer) || !_pve.players) return null;
                if (victimPlayer.IsSleeping() && !_pve.sleepers) return null;
                ulong src = attacker != null ? (ulong)attacker.userID : (fromTrap ? init.OwnerID : 0UL);
                if (src == 0UL || src == victimPlayer.userID) return null; // caídas, entorno, uno mismo
                if (InPvpZone((attacker != null ? attacker.transform.position : init.transform.position), victimPlayer.transform.position)) return null;
                return Block(attacker, info);
            }

            if (!_pve.buildings || attacker == null || entity.OwnerID == 0UL) return null;
            if (CanTouch(attacker, entity)) return null;
            if (InPvpZone(attacker.transform.position, entity.transform.position)) return null;
            return Block(attacker, info);
        }

        // scrapwarden.pve <json en base64>  (sin argumento: devuelve la configuración)
        [ConsoleCommand("scrapwarden.pve")]
        private void CmdPve(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            if (arg.HasArgs(1))
            {
                PveConfig c;
                try { c = JsonConvert.DeserializeObject<PveConfig>(FromB64(arg.GetString(0))); } catch { c = null; }
                if (c == null) { arg.ReplyWith(Reply(new { error = "bad_pve" })); return; }
                if (c.zones == null) c.zones = new List<PveZone>();
                _pve = c;
                Interface.Oxide.DataFileSystem.WriteObject(PveFile, _pve);
            }
            arg.ReplyWith(Reply(new { ok = true, pve = _pve, truepve = plugins.Find("TruePVE") != null }));
        }

        #endregion

        #region Bases (armarios) para limpiar las abandonadas

        [ConsoleCommand("scrapwarden.bases")]
        private void CmdBases(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var list = new List<object>();
            foreach (var net in BaseNetworkable.serverEntities)
            {
                var tc = net as BuildingPrivlidge;
                if (tc == null || tc.IsDestroyed) continue;
                var b = tc.GetBuilding();
                var pos = tc.transform.position;
                list.Add(new
                {
                    id = tc.net.ID.Value.ToString(),
                    owner = tc.OwnerID.ToString(),
                    authed = AuthedIds(tc),
                    x = Math.Round(pos.x), z = Math.Round(pos.z),
                    blocks = b?.buildingBlocks?.Count ?? 0,
                    entities = b?.decayEntities?.Count ?? 0,
                });
            }
            arg.ReplyWith(Reply(new { ok = true, bases = list }));
        }

        private static List<string> AuthedIds(BuildingPrivlidge tc)
        {
            var ids = new List<string>();
            foreach (var a in tc.authorizedPlayers) ids.Add(a.ToString());
            return ids;
        }

        // scrapwarden.base.remove <id del armario>: borra la base entera (bloques y objetos del edificio)
        [ConsoleCommand("scrapwarden.base.remove")]
        private void CmdBaseRemove(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            ulong id;
            if (!ulong.TryParse(arg.GetString(0), out id)) { arg.ReplyWith(Reply(new { error = "bad_id" })); return; }
            var tc = BaseNetworkable.serverEntities.Find(new NetworkableId(id)) as BuildingPrivlidge;
            if (tc == null) { arg.ReplyWith(Reply(new { error = "not_found" })); return; }
            var b = tc.GetBuilding();
            var ents = b?.decayEntities != null ? b.decayEntities.ToList() : new List<DecayEntity>();
            var count = 0;
            foreach (var e in ents) if (e != null && !e.IsDestroyed) { e.Kill(BaseNetworkable.DestroyMode.None); count++; }
            if (!tc.IsDestroyed) { tc.Kill(BaseNetworkable.DestroyMode.None); count++; }
            arg.ReplyWith(Reply(new { ok = true, removed = count }));
        }

        #endregion


        #region Extras PvE: pilas, puertas automáticas, hornos, kits, casas y teletransporte

        private class KitItem { public string s; public int a = 1; public ulong skin; }
        private class Kit
        {
            public string name;
            public List<KitItem> items = new List<KitItem>();
            public int cooldown = 0;     // minutos entre usos (0 = sin espera)
            public int uses = 0;         // usos máximos por wipe (0 = sin límite)
            public string group = "";    // grupo de Oxide necesario (vacío = todos)
            public bool respawn = false; // se entrega al reaparecer
        }
        private class ExtrasConfig
        {
            public float stackMult = 1f;
            public Dictionary<string, int> stacks = new Dictionary<string, int>();
            public bool doors = false;
            public float doorSeconds = 5f;
            public bool furnace = false;
            public List<Kit> kits = new List<Kit>();
            public bool homes = false;
            public int maxHomes = 3;
            public int homeCooldown = 300;   // segundos
            public bool tpr = false;
            public int tprCooldown = 300;
            public int countdown = 10;       // segundos antes de teletransportar
            public int combatBlock = 30;     // segundos sin recibir daño para poder teletransportarse
            public Dictionary<string, string> msg = new Dictionary<string, string>();
        }
        private class Home { public string name; public float x, y, z; public ulong tc; }
        private class ExtrasData
        {
            public Dictionary<ulong, List<Home>> homes = new Dictionary<ulong, List<Home>>();
            public Dictionary<string, double> cool = new Dictionary<string, double>();   // "id:clave" -> unix s
            public Dictionary<string, int> uses = new Dictionary<string, int>();         // "id:kit" -> usos
            public List<ulong> noAutoDoor = new List<ulong>();
        }
        private class PendingTp { public Timer timer; public float started; public string what; }

        private const string ExtrasFile = "ScrapwardenBridge_extras";
        private const string ExtrasDataFile = "ScrapwardenBridge_extras_data";
        private ExtrasConfig _ex = new ExtrasConfig();
        private ExtrasData _exd = new ExtrasData();
        private readonly Dictionary<int, int> _stackOrig = new Dictionary<int, int>();
        private readonly Dictionary<ulong, PendingTp> _pendingTp = new Dictionary<ulong, PendingTp>();
        private readonly Dictionary<ulong, ulong> _tpRequests = new Dictionary<ulong, ulong>();   // destino -> quien pide
        private bool _splitting;
        private bool _exDirty;

        private static double Now() { return (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalSeconds; }

        private string M(string key, params object[] args)
        {
            string t;
            if (_ex.msg == null || !_ex.msg.TryGetValue(key, out t) || string.IsNullOrEmpty(t)) t = key;
            for (var i = 0; i < args.Length; i++) t = t.Replace("{" + i + "}", Convert.ToString(args[i]));
            return t;
        }

        private void LoadExtras()
        {
            try { _ex = Interface.Oxide.DataFileSystem.ReadObject<ExtrasConfig>(ExtrasFile) ?? new ExtrasConfig(); } catch { _ex = new ExtrasConfig(); }
            try { _exd = Interface.Oxide.DataFileSystem.ReadObject<ExtrasData>(ExtrasDataFile) ?? new ExtrasData(); } catch { _exd = new ExtrasData(); }
            if (_ex.kits == null) _ex.kits = new List<Kit>();
            if (_ex.stacks == null) _ex.stacks = new Dictionary<string, int>();
            if (_exd.homes == null) _exd.homes = new Dictionary<ulong, List<Home>>();
            if (_exd.cool == null) _exd.cool = new Dictionary<string, double>();
            if (_exd.uses == null) _exd.uses = new Dictionary<string, int>();
            if (_exd.noAutoDoor == null) _exd.noAutoDoor = new List<ulong>();
            ApplyStacks();
            timer.Every(60f, () => { if (_exDirty) SaveExtrasData(); });
        }
        private void SaveExtrasData() { _exDirty = false; Interface.Oxide.DataFileSystem.WriteObject(ExtrasDataFile, _exd); }

        private void ApplyStacks()
        {
            foreach (var def in ItemManager.itemList)
            {
                int orig;
                if (!_stackOrig.TryGetValue(def.itemid, out orig)) { orig = def.stackable; _stackOrig[def.itemid] = orig; }
                int v;
                if (_ex.stacks.TryGetValue(def.shortname, out v) && v > 0) def.stackable = v;
                else if (orig > 1 && _ex.stackMult > 1f) def.stackable = (int)Math.Min(int.MaxValue / 4, Math.Round(orig * _ex.stackMult));
                else def.stackable = orig;
            }
        }
        private void RestoreStacks()
        {
            foreach (var def in ItemManager.itemList) { int o; if (_stackOrig.TryGetValue(def.itemid, out o)) def.stackable = o; }
        }

        // scrapwarden.extras <json en base64>: configuración de pilas, puertas, hornos, kits, casas y TP
        [ConsoleCommand("scrapwarden.extras")]
        private void CmdExtras(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            if (arg.HasArgs(1))
            {
                ExtrasConfig c;
                try { c = JsonConvert.DeserializeObject<ExtrasConfig>(FromB64(arg.GetString(0))); } catch { c = null; }
                if (c == null) { arg.ReplyWith(Reply(new { error = "bad_extras" })); return; }
                if (c.kits == null) c.kits = new List<Kit>();
                if (c.stacks == null) c.stacks = new Dictionary<string, int>();
                if (c.msg == null) c.msg = new Dictionary<string, string>();
                _ex = c;
                Interface.Oxide.DataFileSystem.WriteObject(ExtrasFile, _ex);
                ApplyStacks();
            }
            var unknown = new List<string>();
            foreach (var k in _ex.kits) foreach (var it in k.items) if (ItemManager.FindItemDefinition(it.s) == null) unknown.Add(it.s);
            foreach (var kv in _ex.stacks) if (ItemManager.FindItemDefinition(kv.Key) == null) unknown.Add(kv.Key);
            arg.ReplyWith(Reply(new { ok = true, unknown = unknown.Distinct().ToList(), homes = _exd.homes.Values.Sum(h => h.Count) }));
        }

        // ---- Puertas automáticas ----
        private void OnDoorOpened(Door door, BasePlayer player)
        {
            if (!_ex.doors || door == null || player == null || door.OwnerID == 0UL) return;
            if (_exd.noAutoDoor.Contains(player.userID)) return;
            var d = door;
            timer.Once(Mathf.Clamp(_ex.doorSeconds, 1f, 60f), () =>
            {
                if (d == null || d.IsDestroyed || !d.IsOpen()) return;
                d.SetOpen(false, false);
            });
        }

        [ChatCommand("autodoor")]
        private void ChatAutoDoor(BasePlayer player, string command, string[] args)
        {
            if (!_ex.doors) { player.ChatMessage(M("off")); return; }
            if (_exd.noAutoDoor.Remove(player.userID)) player.ChatMessage(M("door_on"));
            else { _exd.noAutoDoor.Add(player.userID); player.ChatMessage(M("door_off")); }
            _exDirty = true;
        }

        // ---- Hornos: reparte el mineral entre las casillas de entrada ----
        private void OnItemAddedToContainer(ItemContainer container, Item item)
        {
            if (!_ex.furnace || _splitting || container == null || item == null) return;
            var oven = container.entityOwner as BaseOven;
            if (oven == null || oven.inputSlots < 2 || item.info.GetComponent<ItemModCookable>() == null) return;
            var range = oven.GetAllowedSlots(item);
            if (!range.HasValue || item.position < range.Value.Min || item.position > range.Value.Max) return;
            var c = container; var def = item.info;
            NextTick(() => SplitOven(c, def, range.Value.Min, range.Value.Max));
        }

        private void SplitOven(ItemContainer c, ItemDefinition def, int min, int max)
        {
            if (c == null || c.uid.Value == 0) return;
            _splitting = true;
            try
            {
                var same = new List<Item>(); var free = new List<int>();
                for (var i = min; i <= max && i < c.capacity; i++)
                {
                    var it = c.GetSlot(i);
                    if (it == null) free.Add(i);
                    else if (it.info.itemid == def.itemid && it.skin == 0UL) same.Add(it);
                }
                var slots = same.Count + free.Count;
                if (same.Count == 0 || slots < 2) return;
                var total = same.Sum(it => it.amount);
                if (total < slots) slots = total;
                var per = total / slots; var rest = total % slots;
                var idx = 0;
                foreach (var it in same)
                {
                    if (idx < slots) { it.amount = per + (idx < rest ? 1 : 0); it.MarkDirty(); }
                    else it.Remove();
                    idx++;
                }
                foreach (var slot in free)
                {
                    if (idx >= slots) break;
                    var n = ItemManager.Create(def, per + (idx < rest ? 1 : 0));
                    if (n != null && !n.MoveToContainer(c, slot, false)) n.Remove();
                    idx++;
                }
                c.MarkDirty();
            }
            catch (Exception e) { PrintWarning("Furnace split: " + e.Message); }
            finally { _splitting = false; }
        }

        // ---- Kits ----
        private bool InGroup(BasePlayer p, string g) { return string.IsNullOrEmpty(g) || permission.UserHasGroup(p.UserIDString, g); }

        private string KitState(BasePlayer p, Kit k)
        {
            if (!InGroup(p, k.group)) return M("kit_group", k.group);
            int used; _exd.uses.TryGetValue(p.UserIDString + ":" + k.name, out used);
            if (k.uses > 0 && used >= k.uses) return M("kit_used");
            double last; _exd.cool.TryGetValue(p.UserIDString + ":kit:" + k.name, out last);
            var wait = last + k.cooldown * 60 - Now();
            if (k.cooldown > 0 && wait > 0) return M("kit_wait", Fmt(wait));
            return null;
        }

        private static string Fmt(double s)
        {
            var t = TimeSpan.FromSeconds(Math.Ceiling(s));
            return t.TotalHours >= 1 ? string.Format("{0}h {1}m", (int)t.TotalHours, t.Minutes) : t.TotalMinutes >= 1 ? string.Format("{0}m {1}s", t.Minutes, t.Seconds) : string.Format("{0}s", t.Seconds);
        }

        private void GiveKit(BasePlayer p, Kit k)
        {
            foreach (var it in k.items)
            {
                var item = ItemManager.CreateByName(it.s, Math.Max(1, it.a), it.skin);
                if (item != null) p.GiveItem(item);
            }
            var key = p.UserIDString + ":" + k.name; int used; _exd.uses.TryGetValue(key, out used);
            _exd.uses[key] = used + 1;
            _exd.cool[p.UserIDString + ":kit:" + k.name] = Now();
            _exDirty = true;
        }

        [ChatCommand("kit")]
        private void ChatKit(BasePlayer player, string command, string[] args)
        {
            var kits = MenuKits();
            if (kits.Count == 0) { player.ChatMessage(M("off")); return; }
            if (args.Length == 0) { KitDraw(player, 0); return; }   // sin nombre: ventana con todos los kits
            var kit = kits.FirstOrDefault(k => string.Equals(k.name, args[0], StringComparison.OrdinalIgnoreCase));
            if (kit == null) { player.ChatMessage(M("kit_unknown", args[0])); return; }
            var why = KitState(player, kit);
            if (why != null) { player.ChatMessage(why); return; }
            GiveKit(player, kit);
            player.ChatMessage(M("kit_given", kit.name));
        }

        // ---- Ventana de kits (/kit) ----
        private const string KitRoot = "swkit.root";
        private const int KitsPerPage = 6;
        private List<Kit> MenuKits() { return _ex.kits.Where(k => !k.respawn || k.cooldown > 0).ToList(); }

        [ConsoleCommand("swkit.ui")]
        private void CmdKitUi(ConsoleSystem.Arg arg)
        {
            var p = arg.Player(); if (p == null) return;
            var a = arg.GetString(0);
            if (a == "close") { CuiHelper.DestroyUi(p, KitRoot); return; }
            if (a == "page") { KitDraw(p, arg.GetInt(1)); return; }
            if (a == "claim")
            {
                var kits = MenuKits(); var i = arg.GetInt(1, -1);
                if (i < 0 || i >= kits.Count) return;
                var why = KitState(p, kits[i]);
                if (why != null) p.ChatMessage(why);
                else { GiveKit(p, kits[i]); p.ChatMessage(M("kit_given", kits[i].name)); }
                KitDraw(p, i / KitsPerPage);
            }
        }

        private void KitDraw(BasePlayer p, int page)
        {
            var kits = MenuKits();
            var pages = Math.Max(1, (kits.Count + KitsPerPage - 1) / KitsPerPage);
            page = Mathf.Clamp(page, 0, pages - 1);
            CuiHelper.DestroyUi(p, KitRoot);
            var c = new CuiElementContainer();
            c.Add(new CuiPanel { Image = { Color = "0 0 0 0.45" }, RectTransform = { AnchorMin = "0 0", AnchorMax = "1 1" }, CursorEnabled = true }, "Overlay", KitRoot);
            UiBox(c, KitRoot, "swkit.win", CBg, 0.2f, 0.14f, 0.8f, 0.86f);
            UiText(c, "swkit.win", "<b>" + M("kit_title") + "</b>", 20, CText, TextAnchor.MiddleLeft, 0.03f, 0.92f, 0.6f, 0.98f);
            UiBtn(c, "swkit.win", "✕", "swkit.ui close", COxide, 0.93f, 0.925f, 0.975f, 0.975f, 14);
            for (var n = 0; n < KitsPerPage; n++)
            {
                var i = page * KitsPerPage + n; if (i >= kits.Count) break;
                var k = kits[i]; var why = KitState(p, k);
                int col = n % 2, row = n / 2;
                float x0 = 0.03f + col * 0.48f, x1 = x0 + 0.46f, y1 = 0.89f - row * 0.27f, y0 = y1 - 0.25f;
                var id = "swkit.k" + n;
                UiBox(c, "swkit.win", id, CRow, x0, y0, x1, y1);
                // Nombre y estado
                int used; _exd.uses.TryGetValue(p.UserIDString + ":" + k.name, out used);
                var info = new List<string>();
                if (k.cooldown > 0) info.Add(M("kit_every", Fmt(k.cooldown * 60)));
                if (k.uses > 0) info.Add(M("kit_left", Math.Max(0, k.uses - used), k.uses));
                if (k.respawn) info.Add(M("kit_respawn"));
                UiText(c, id, "<b>" + k.name + "</b>", 15, CText, TextAnchor.UpperLeft, 0.04f, 0.72f, 0.7f, 0.95f);
                UiText(c, id, string.Join(" · ", info.ToArray()), 10, CMuted, TextAnchor.UpperLeft, 0.04f, 0.56f, 0.96f, 0.74f);
                // Objetos con su imagen y cantidad
                var shown = k.items.Take(7).ToList();
                for (var j = 0; j < shown.Count; j++)
                {
                    float ix0 = 0.04f + j * 0.12f, ix1 = ix0 + 0.105f;
                    var cell = id + ".i" + j;
                    UiBox(c, id, cell, CPanel, ix0, 0.26f, ix1, 0.54f);
                    UiIcon(c, cell, shown[j].s, 0.1f, 0.12f, 0.9f, 0.92f);
                    if (shown[j].a > 1) UiText(c, cell, "x" + (shown[j].a >= 10000 ? (shown[j].a / 1000) + "k" : shown[j].a.ToString()), 9, CText, TextAnchor.LowerRight, 0f, 0f, 0.95f, 0.4f);
                }
                if (k.items.Count > 7) UiText(c, id, "+" + (k.items.Count - 7), 12, CMuted, TextAnchor.MiddleLeft, 0.88f, 0.26f, 0.99f, 0.54f);
                // Reclamar o por qué no
                if (why == null) UiBtn(c, id, M("kit_claim"), "swkit.ui claim " + i, CPatina, 0.04f, 0.05f, 0.4f, 0.21f, 12);
                else UiText(c, id, why, 10, CAmber, TextAnchor.MiddleLeft, 0.04f, 0.04f, 0.96f, 0.22f);
            }
            if (pages > 1)
            {
                UiText(c, "swkit.win", (page + 1) + " / " + pages, 12, CMuted, TextAnchor.MiddleCenter, 0.4f, 0.02f, 0.6f, 0.07f);
                if (page > 0) UiBtn(c, "swkit.win", "◀", "swkit.ui page " + (page - 1), CSteel, 0.3f, 0.02f, 0.38f, 0.07f, 12);
                if (page < pages - 1) UiBtn(c, "swkit.win", "▶", "swkit.ui page " + (page + 1), CSteel, 0.62f, 0.02f, 0.7f, 0.07f, 12);
            }
            CuiHelper.AddUi(p, c);
        }

        private void OnPlayerRespawned(BasePlayer player)
        {
            if (player == null || !IsRealPlayer(player)) return;
            if (GgOn()) { GgRespawned(player); return; }   // en Gun Game no hay kits de reaparición
            foreach (var k in _ex.kits.Where(k => k.respawn))
                if (KitState(player, k) == null) GiveKit(player, k);
        }

        // ---- Casas y teletransporte ----
        private string CanTeleport(BasePlayer p)
        {
            if (p.IsDead() || p.IsWounded()) return M("tp_dead");
            if (_ex.combatBlock > 0 && p.SecondsSinceAttacked < _ex.combatBlock) return M("tp_combat", Fmt(_ex.combatBlock - p.SecondsSinceAttacked));
            if (p.IsBuildingBlocked()) return M("tp_blocked");
            if (p.isMounted) return M("tp_mounted");
            if (_pendingTp.ContainsKey(p.userID)) return M("tp_pending");
            return null;
        }

        private string Cooldown(BasePlayer p, string key, int seconds)
        {
            double last; _exd.cool.TryGetValue(p.UserIDString + ":" + key, out last);
            var wait = last + seconds - Now();
            return seconds > 0 && wait > 0 ? M("tp_wait", Fmt(wait)) : null;
        }

        private void StartTp(BasePlayer p, string what, string coolKey, Func<Vector3?> target)
        {
            var start = Time.realtimeSinceStartup;
            var attacked = p.lastAttackedTime;
            var pend = new PendingTp { started = start, what = what };
            _pendingTp[p.userID] = pend;
            p.ChatMessage(M("tp_countdown", what, _ex.countdown));
            pend.timer = timer.Once(Math.Max(0, _ex.countdown), () =>
            {
                _pendingTp.Remove(p.userID);
                if (p == null || !p.IsConnected || p.IsDead()) return;
                if (p.lastAttackedTime > attacked) { p.ChatMessage(M("tp_cancel_hurt")); return; }
                var pos = target();
                if (!pos.HasValue) return;
                if (p.isMounted) p.EnsureDismounted();
                p.Teleport(pos.Value);
                _exd.cool[p.UserIDString + ":" + coolKey] = Now();
                _exDirty = true;
            });
        }

        private List<Home> HomesOf(BasePlayer p)
        {
            List<Home> list;
            if (!_exd.homes.TryGetValue(p.userID, out list)) { list = new List<Home>(); _exd.homes[p.userID] = list; }
            // Las casas cuyo armario ya no existe o ya no autoriza al jugador se quitan
            list.RemoveAll(h => { var tc = BaseNetworkable.serverEntities.Find(new NetworkableId(h.tc)) as BuildingPrivlidge; return tc == null || !tc.IsAuthed(p); });
            return list;
        }

        [ChatCommand("sethome")]
        private void ChatSetHome(BasePlayer player, string command, string[] args)
        {
            if (!_ex.homes) { player.ChatMessage(M("off")); return; }
            var name = args.Length > 0 ? args[0].ToLowerInvariant() : "casa";
            if (name.Length > 20) name = name.Substring(0, 20);
            var priv = player.GetBuildingPrivilege();
            if (priv == null || !priv.IsAuthed(player)) { player.ChatMessage(M("home_need_tc")); return; }
            var list = HomesOf(player);
            var old = list.FirstOrDefault(h => h.name == name);
            if (old == null && list.Count >= _ex.maxHomes) { player.ChatMessage(M("home_max", _ex.maxHomes)); return; }
            if (old != null) list.Remove(old);
            var pos = player.transform.position;
            list.Add(new Home { name = name, x = pos.x, y = pos.y + 0.2f, z = pos.z, tc = priv.net.ID.Value });
            _exDirty = true;
            player.ChatMessage(M("home_set", name));
        }

        [ChatCommand("delhome")]
        private void ChatDelHome(BasePlayer player, string command, string[] args)
        {
            if (args.Length == 0) { player.ChatMessage(M("home_usage")); return; }
            var n = HomesOf(player).RemoveAll(h => h.name == args[0].ToLowerInvariant());
            _exDirty = true;
            player.ChatMessage(n > 0 ? M("home_deleted", args[0]) : M("home_unknown", args[0]));
        }

        [ChatCommand("home")]
        private void ChatHome(BasePlayer player, string command, string[] args)
        {
            if (!_ex.homes) { player.ChatMessage(M("off")); return; }
            var list = HomesOf(player);
            if (args.Length == 0)
            {
                player.ChatMessage(list.Count == 0 ? M("home_none") : M("home_list", string.Join(", ", list.Select(h => h.name).ToArray())));
                return;
            }
            var home = list.FirstOrDefault(h => h.name == args[0].ToLowerInvariant());
            if (home == null) { player.ChatMessage(M("home_unknown", args[0])); return; }
            var why = CanTeleport(player) ?? Cooldown(player, "home", _ex.homeCooldown);
            if (why != null) { player.ChatMessage(why); return; }
            var h2 = home;
            StartTp(player, h2.name, "home", () => HomesOf(player).Contains(h2) ? (Vector3?)new Vector3(h2.x, h2.y, h2.z) : null);
        }

        [ChatCommand("tpr")]
        private void ChatTpr(BasePlayer player, string command, string[] args)
        {
            if (!_ex.tpr) { player.ChatMessage(M("off")); return; }
            if (args.Length == 0) { player.ChatMessage(M("tpr_usage")); return; }
            var q = string.Join(" ", args).ToLowerInvariant();
            var target = BasePlayer.activePlayerList.FirstOrDefault(p => p != player && p.displayName.ToLowerInvariant().Contains(q));
            if (target == null) { player.ChatMessage(M("tpr_notfound", q)); return; }
            var why = CanTeleport(player) ?? Cooldown(player, "tpr", _ex.tprCooldown);
            if (why != null) { player.ChatMessage(why); return; }
            _tpRequests[target.userID] = player.userID;
            player.ChatMessage(M("tpr_sent", target.displayName));
            target.ChatMessage(M("tpr_got", player.displayName));
            var tid = target.userID; var pid = player.userID;
            timer.Once(30f, () => { ulong who; if (_tpRequests.TryGetValue(tid, out who) && who == pid) _tpRequests.Remove(tid); });
        }

        [ChatCommand("tpa")]
        private void ChatTpa(BasePlayer player, string command, string[] args)
        {
            ulong fromId;
            if (!_tpRequests.TryGetValue(player.userID, out fromId)) { player.ChatMessage(M("tpa_none")); return; }
            _tpRequests.Remove(player.userID);
            var from = BasePlayer.FindByID(fromId);
            if (from == null || !from.IsConnected) { player.ChatMessage(M("tpa_none")); return; }
            var why = CanTeleport(from);
            if (why != null) { from.ChatMessage(why); player.ChatMessage(M("tpa_failed")); return; }
            player.ChatMessage(M("tpa_ok", from.displayName));
            var dest = player;
            StartTp(from, dest.displayName, "tpr", () => dest != null && dest.IsConnected && !dest.IsDead() ? (Vector3?)dest.transform.position : null);
        }

        [ChatCommand("tpc")]
        private void ChatTpc(BasePlayer player, string command, string[] args)
        {
            PendingTp pend;
            if (_pendingTp.TryGetValue(player.userID, out pend)) { pend.timer?.Destroy(); _pendingTp.Remove(player.userID); player.ChatMessage(M("tp_cancelled")); }
            else if (_tpRequests.Remove(player.userID)) player.ChatMessage(M("tp_cancelled"));
        }


        #endregion


        #region Eventos PvE: jefes y zombis nocturnos

        private class LootItem { public string s; public int a = 1; }
        private class BossConfig
        {
            public bool enabled = false;
            public int everyMin = 180;       // minutos entre jefes
            public int durationMin = 30;     // si nadie lo mata, se va
            public string name = "Jefe";
            public string prefab = "heavy";  // heavy | full | roam
            public float health = 1500f;
            public float damage = 1f;        // multiplicador del daño que hace
            public int guards = 4;
            public float guardHealth = 150f;
            public string crate = "elite";   // elite | hackable | none
            public List<LootItem> loot = new List<LootItem>();   // vacío = botín normal de la caja
            public int reserveMin = 5;       // la caja es del equipo que más daño hizo durante estos minutos
            public bool marker = true;
            public List<PveZone> places = new List<PveZone>();   // monumentos permitidos (vacío = cualquiera grande en tierra)
            public BossScale scale = new BossScale();
            public BossAbilities abilities = new BossAbilities();
            public int count = 5;            // jefes a la vez repartidos por el mapa
            public Dictionary<string, bool> tiers = new Dictionary<string, bool> { { "easy", true }, { "normal", true }, { "hard", true }, { "extreme", true } };
        }
        // Dificultades: vida, daño, escolta extra, color en el mapa y peso al sortear
        private class BossTier { public string id; public float hp, dmg; public int guards; public Color color; public float weight; public bool grenades, summon; }
        private static readonly BossTier[] BossTiers =
        {
            new BossTier { id = "easy", hp = 0.5f, dmg = 0.6f, guards = -2, color = new Color(0.25f, 0.85f, 0.3f), weight = 30, grenades = false, summon = false },
            new BossTier { id = "normal", hp = 1f, dmg = 1f, guards = 0, color = new Color(0.98f, 0.85f, 0.1f), weight = 35, grenades = true, summon = true },
            new BossTier { id = "hard", hp = 1.8f, dmg = 1.4f, guards = 2, color = new Color(1f, 0.45f, 0.05f), weight = 25, grenades = true, summon = true },
            new BossTier { id = "extreme", hp = 3f, dmg = 2f, guards = 4, color = new Color(0.7f, 0.15f, 0.95f), weight = 10, grenades = true, summon = true },
        };
        // Se adapta a quien lo ataca: más jugadores y más armadura = más vida y más daño
        private class BossScale
        {
            public bool enabled = true;
            public float perPlayer = 0.35f;   // +35 % de vida por cada jugador más
            public float perArmor = 0.15f;    // +15 % por cada punto de armadura (protección contra balas sumada del equipo)
            public float damageShare = 0.5f;  // el daño sube la mitad que la vida
            public float max = 4f;            // como mucho x4
            public int range = 80;            // metros a los que cuenta a los jugadores
        }
        private class BossAbilities
        {
            public bool rage = true; public int rageBelow = 30; public float rageDamage = 1.5f;
            public bool summon = true; public int summonCount = 2;           // al 75, 50 y 25 % de vida
            public bool heal = true; public int healBelow = 40; public int healPct = 25;
            public bool shield = true; public int shieldPct = 50;            // menos daño mientras le quede escolta
            public bool grenades = true; public int grenadeEvery = 20;       // segundos
            public bool bleed = true; public int bleedAmount = 8;
        }
        private class ZombieConfig
        {
            public bool enabled = false;
            public int perPlayer = 3;
            public int max = 40;
            public float health = 100f;
            public float damage = 1f;
            public int minDist = 35;
            public int maxDist = 70;
            public bool day = false;        // también de día
            public bool nearBase = false;   // también cerca de las bases de los jugadores
        }
        private class EventsConfig
        {
            public BossConfig boss = new BossConfig();
            public ZombieConfig zombies = new ZombieConfig();
            public Dictionary<string, string> msg = new Dictionary<string, string>();
        }
        private class BossState
        {
            public BossTier tier;
            public string name = "";
            public ScientistNPC boss;
            public List<ScientistNPC> guards = new List<ScientistNPC>();
            public MapMarkerGenericRadius marker;
            public string where = "";
            public double ends;
            public Dictionary<ulong, float> dmg = new Dictionary<ulong, float>();
            public Dictionary<ulong, float> lastHit = new Dictionary<ulong, float>();
            public float baseHealth;
            public float mult = 1f;
            public bool rage, healed;
            public int summoned;      // cuántos umbrales de invocación se han usado (75, 50, 25)
            public float nextGrenade;
            public Timer tick;
        }
        private class Reserved { public ulong owner; public double until; }

        private const string EventsFile = "ScrapwardenBridge_events";
        private const string PrefabScarecrow = "assets/prefabs/npc/scarecrow/scarecrow.prefab";
        private const string PrefabMarker = "assets/prefabs/tools/map/genericradiusmarker.prefab";
        private EventsConfig _ev = new EventsConfig();
        private readonly List<BossState> _bosses = new List<BossState>();
        private BossState BossOf(BaseEntity e) { if (e == null) return null; foreach (var b in _bosses) if (b.boss == e) return b; return null; }
        private int BossesAlive() { return _bosses.Count(b => b.boss != null && !b.boss.IsDestroyed); }
        private double _nextBoss;
        private double _zForceUntil;                 // «Sacar zombis ahora» desde el panel
        private int _zEligible = -1, _zFails;         // para explicar en el panel por qué no aparecen
        private readonly HashSet<BaseCombatEntity> _zombies = new HashSet<BaseCombatEntity>();
        private readonly Dictionary<ulong, Reserved> _reserved = new Dictionary<ulong, Reserved>();
        private readonly Dictionary<ulong, BossState> _bossExplosives = new Dictionary<ulong, BossState>();
        private const string PrefabGrenade = "assets/prefabs/weapons/f1 grenade/grenade.f1.deployed.prefab";

        private string EM(string key, params object[] args)
        {
            string t;
            if (_ev.msg == null || !_ev.msg.TryGetValue(key, out t) || string.IsNullOrEmpty(t)) t = key;
            for (var i = 0; i < args.Length; i++) t = t.Replace("{" + i + "}", Convert.ToString(args[i]));
            return t;
        }

        private void LoadEvents()
        {
            try { _ev = Interface.Oxide.DataFileSystem.ReadObject<EventsConfig>(EventsFile) ?? new EventsConfig(); } catch { _ev = new EventsConfig(); }
            FixEvents(_ev);
            _nextBoss = Now() + Math.Max(10, _ev.boss.everyMin) * 60;
            timer.Every(30f, EventsTick);
        }
        private static void FixEvents(EventsConfig c)
        {
            if (c.boss == null) c.boss = new BossConfig();
            if (c.zombies == null) c.zombies = new ZombieConfig();
            if (c.msg == null) c.msg = new Dictionary<string, string>();
            if (c.boss.loot == null) c.boss.loot = new List<LootItem>();
            if (c.boss.places == null) c.boss.places = new List<PveZone>();
            if (c.boss.scale == null) c.boss.scale = new BossScale();
            if (c.boss.abilities == null) c.boss.abilities = new BossAbilities();
            if (c.boss.tiers == null) c.boss.tiers = new Dictionary<string, bool>();
        }

        private static string Grid(Vector3 pos)
        {
            try { return MapHelper.PositionToString(pos); } catch { return Math.Round(pos.x) + ", " + Math.Round(pos.z); }
        }

        // Punto por donde pueden andar los NPC cerca de «around». Rust tiene varias navmesh (una por tipo de agente),
        // así que se prueban todas; si no hay ninguna, OnGround da un punto seco sobre el suelo.
        private static bool OnNavMesh(Vector3 around, float radius, out Vector3 point)
        {
            UnityEngine.AI.NavMeshHit hit;
            around.y = TerrainMeta.HeightMap.GetHeight(around);
            if (UnityEngine.AI.NavMesh.SamplePosition(around, out hit, radius, UnityEngine.AI.NavMesh.AllAreas) && Dry(hit.position)) { point = hit.position; return true; }
            for (var i = 0; i < UnityEngine.AI.NavMesh.GetSettingsCount(); i++)
            {
                var f = new UnityEngine.AI.NavMeshQueryFilter { agentTypeID = UnityEngine.AI.NavMesh.GetSettingsByIndex(i).agentTypeID, areaMask = UnityEngine.AI.NavMesh.AllAreas };
                if (UnityEngine.AI.NavMesh.SamplePosition(around, out hit, radius, f) && Dry(hit.position)) { point = hit.position; return true; }
            }
            point = around;
            return false;
        }
        // Seco: ni mar ni ríos ni lagos (la comprobación de agua del propio Rust) y por encima del nivel del mar
        private static bool Dry(Vector3 p)
        {
            try { if (WaterLevel.Test(p + Vector3.up * 0.6f, false, false, null)) return false; } catch { }
            return p.y > 0.5f;
        }
        private static bool OnGround(Vector3 around, out Vector3 point)
        {
            RaycastHit rh;
            var from = new Vector3(around.x, TerrainMeta.HeightMap.GetHeight(around) + 60f, around.z);
            if (Physics.Raycast(from, Vector3.down, out rh, 120f, LayerMask.GetMask("Terrain", "World", "Construction"), QueryTriggerInteraction.Ignore))
                point = rh.point + Vector3.up * 0.2f;
            else point = new Vector3(around.x, TerrainMeta.HeightMap.GetHeight(around) + 0.2f, around.z);
            return Dry(point);
        }

        private static readonly string[] SmallMonuments = { "lighthouse", "oilrig", "oil_rig", "fishing", "compound", "bandit", "outpost", "cave", "power_sub", "substation", "swamp", "ice", "rock", "entrance", "tunnel", "underwater", "iceberg", "gas_station", "supermarket", "warehouse", "mining_quarry", "stables", "ranch", "lake", "canyon", "oasis", "mountain", "harbor_2", "ferry" };
        // Cada jefe en su sitio: lejos de los demás (salvo que no quede otro remedio)
        private bool FarFromBosses(Vector3 p)
        {
            p.y = 0;
            foreach (var b in _bosses) { if (b.boss == null || b.boss.IsDestroyed) continue; var q = b.boss.transform.position; q.y = 0; if (Vector3.Distance(p, q) < 300f) return false; }
            return true;
        }
        private bool PickBossSpot(out Vector3 pos, out string where)
        {
            pos = Vector3.zero; where = "";
            var spots = new List<KeyValuePair<string, Vector3>>();
            if (_ev.boss.places.Count > 0)
                foreach (var z in _ev.boss.places) spots.Add(new KeyValuePair<string, Vector3>(z.name, new Vector3(z.x, 0, z.z)));
            else if (TerrainMeta.Path != null)
                foreach (var m in TerrainMeta.Path.Monuments)
                {
                    if (m == null) continue;
                    var n = m.name.ToLowerInvariant();
                    if (m.IsSafeZone || SmallMonuments.Any(k => n.Contains(k))) continue;
                    spots.Add(new KeyValuePair<string, Vector3>(string.IsNullOrEmpty(m.displayPhrase?.english) ? m.name : m.displayPhrase.english, m.transform.position));
                }
            for (var tries = 0; tries < 24 && spots.Count > 0; tries++)
            {
                var sp = spots[UnityEngine.Random.Range(0, spots.Count)];
                if (FarFromBosses(sp.Value) == false && tries < 9) continue;
                var off = UnityEngine.Random.insideUnitCircle * 25f;
                Vector3 p;
                if (OnNavMesh(sp.Value + new Vector3(off.x, 0, off.y), 30f, out p)) { pos = p; where = sp.Key; return true; }
            }
            // Sin navmesh: sobre el suelo, al lado del monumento
            for (var tries = 0; tries < 24 && spots.Count > 0; tries++)
            {
                var sp = spots[UnityEngine.Random.Range(0, spots.Count)];
                if (FarFromBosses(sp.Value) == false && tries < 9) continue;
                var off = UnityEngine.Random.insideUnitCircle.normalized * UnityEngine.Random.Range(20f, 45f);
                Vector3 p;
                if (OnGround(sp.Value + new Vector3(off.x, 0, off.y), out p)) { pos = p; where = sp.Key; Puts("Boss: no navmesh near " + sp.Key + ", placed on the ground"); return true; }
            }
            return false;
        }

        private ScientistNPC SpawnScientist(string prefab, Vector3 pos, float health, string name)
        {
            var path = prefab == "roam" ? "assets/rust.ai/agents/npcplayer/humannpc/scientist/scientistnpc_roam.prefab"
                     : prefab == "full" ? "assets/rust.ai/agents/npcplayer/humannpc/scientist/scientistnpc_full_any.prefab"
                     : "assets/rust.ai/agents/npcplayer/humannpc/scientist/scientistnpc_heavy.prefab";
            var npc = GameManager.server.CreateEntity(path, pos, Quaternion.Euler(0, UnityEngine.Random.Range(0, 360), 0)) as ScientistNPC;
            if (npc == null) return null;
            npc.Spawn();
            if (!string.IsNullOrEmpty(name)) npc.displayName = name;
            var hp = Mathf.Clamp(health, 10f, 100000f);
            npc.startHealth = hp;
            npc.InitializeHealth(hp, hp);
            return npc;
        }

        // Saca jefes hasta llegar a «count» (cada uno con su dificultad); devuelve un error solo si no sale ninguno
        private string StartBosses(bool announce)
        {
            var want = Mathf.Clamp(_ev.boss.count, 1, 10) - BossesAlive();
            if (want <= 0) return "boss_active";
            var tiers = PickTiers(want);
            string err = null; var made = new List<BossState>();
            foreach (var tier in tiers) { var st = SpawnBoss(tier, out err); if (st != null) made.Add(st); }
            if (made.Count == 0) return err ?? "boss_no_spot";
            if (announce)
            {
                if (made.Count == 1) PrintToChat(EM("boss_start", made[0].name, made[0].where));
                else PrintToChat(EM("boss_wave", made.Count));
            }
            return null;
        }
        // Reparte dificultades: una de cada activa y el resto al azar según su peso
        private List<BossTier> PickTiers(int n)
        {
            var on = BossTiers.Where(t => { bool v; return _ev.boss.tiers == null || !_ev.boss.tiers.TryGetValue(t.id, out v) || v; }).ToList();
            if (on.Count == 0) on.Add(BossTiers[1]);
            var outp = new List<BossTier>();
            foreach (var t in on.OrderBy(x => UnityEngine.Random.value)) if (outp.Count < n) outp.Add(t);
            var total = on.Sum(t => t.weight);
            while (outp.Count < n)
            {
                var r = UnityEngine.Random.value * total;
                foreach (var t in on) { r -= t.weight; if (r <= 0) { outp.Add(t); break; } }
                if (r > 0) outp.Add(on[on.Count - 1]);
            }
            return outp;
        }
        private BossState SpawnBoss(BossTier tier, out string error)
        {
            error = null;
            Vector3 pos; string where;
            if (!PickBossSpot(out pos, out where)) { error = "boss_no_spot"; return null; }
            var st = new BossState { tier = tier };
            st.name = _ev.boss.name + " · " + EM("tier_" + tier.id);
            st.boss = SpawnScientist(_ev.boss.prefab, pos, _ev.boss.health * tier.hp, st.name);
            if (st.boss == null) { error = "boss_spawn_failed"; return null; }
            var guardHp = _ev.boss.guardHealth * (1f + (tier.hp - 1f) * 0.5f);
            for (var i = 0; i < Mathf.Clamp(_ev.boss.guards + tier.guards, 0, 12); i++)
            {
                var off = UnityEngine.Random.insideUnitCircle * 6f; Vector3 gp;
                if (!OnNavMesh(pos + new Vector3(off.x, 0, off.y), 6f, out gp) && !OnGround(pos + new Vector3(off.x, 0, off.y), out gp)) continue;
                var g = SpawnScientist("roam", gp, guardHp, "");
                if (g != null) st.guards.Add(g);
            }
            if (_ev.boss.marker)
            {
                // Círculo en el mapa del juego (tecla G) con el color de la dificultad
                st.marker = GameManager.server.CreateEntity(PrefabMarker, pos) as MapMarkerGenericRadius;
                if (st.marker != null)
                {
                    st.marker.alpha = 0.75f; st.marker.color1 = tier.color; st.marker.color2 = Color.black; st.marker.radius = tier.id == "extreme" ? 0.4f : 0.3f;
                    st.marker.Spawn(); st.marker.SendUpdate();
                }
            }
            st.where = string.IsNullOrEmpty(where) ? Grid(pos) : where + " (" + Grid(pos) + ")";
            st.ends = Now() + Math.Max(5, _ev.boss.durationMin) * 60;
            st.baseHealth = st.boss.MaxHealth();
            st.nextGrenade = Time.realtimeSinceStartup + 15f;
            _bosses.Add(st);
            st.tick = timer.Every(2f, () => BossTick(st));
            Emit("pve_event", new Dictionary<string, object> { { "kind", "boss_start" }, { "name", st.name }, { "where", st.where }, { "tier", tier.id } });
            return st;
        }

        private void EndBoss(BossState st, bool escaped)
        {
            if (st == null || !_bosses.Remove(st)) return;
            st.tick?.Destroy();
            if (_bosses.Count == 0) _nextBoss = Now() + Math.Max(10, _ev.boss.everyMin) * 60;
            foreach (var g in st.guards) if (g != null && !g.IsDestroyed) g.Kill();
            if (st.marker != null && !st.marker.IsDestroyed) st.marker.Kill();
            if (escaped)
            {
                if (st.boss != null && !st.boss.IsDestroyed) st.boss.Kill();
                PrintToChat(EM("boss_escaped", st.name));
                Emit("pve_event", new Dictionary<string, object> { { "kind", "boss_escaped" }, { "name", st.name } });
            }
        }

        private object EventsTakeDamage(BaseCombatEntity entity, HitInfo info)
        {
            if (info == null || entity == null) return null;
            if (entity.net != null && _qNpcs.ContainsKey(entity.net.ID.Value)) { info.damageTypes.ScaleAll(0f); return true; }
            var init = info.Initiator;
            // Las granadas del jefe no rompen bases
            if (init != null && init.net != null && _bossExplosives.ContainsKey(init.net.ID.Value) && !(entity is BasePlayer)) { info.damageTypes.ScaleAll(0f); return true; }
            BossState st = null;
            if (_bosses.Count > 0 && init != null) { st = BossOf(init); if (st == null && init.net != null) _bossExplosives.TryGetValue(init.net.ID.Value, out st); }
            if (st != null)
            {
                var mul = _ev.boss.damage * st.tier.dmg * (1f + (st.mult - 1f) * Mathf.Clamp01(_ev.boss.scale.damageShare)) * (st.rage ? Mathf.Clamp(_ev.boss.abilities.rageDamage, 1f, 5f) : 1f);
                if (Math.Abs(mul - 1f) > 0.01f) info.damageTypes.ScaleAll(Mathf.Clamp(mul, 0.1f, 20f));
                var vp = entity as BasePlayer;
                if (_ev.boss.abilities.bleed && init == st.boss && vp != null && IsRealPlayer(vp)) vp.metabolism.bleeding.Add(Mathf.Clamp(_ev.boss.abilities.bleedAmount, 1, 50));
            }
            else if (init is BaseCombatEntity && _zombies.Contains((BaseCombatEntity)init) && _ev.zombies.damage != 1f) info.damageTypes.ScaleAll(Mathf.Clamp(_ev.zombies.damage, 0.1f, 10f));
            // Daño que recibe el jefe: escudo mientras le quede escolta, y quién le pega
            st = _bosses.Count > 0 ? BossOf(entity) : null;
            if (st != null)
            {
                if (_ev.boss.abilities.shield && st.guards.Any(g => g != null && !g.IsDestroyed)) info.damageTypes.ScaleAll(1f - Mathf.Clamp(_ev.boss.abilities.shieldPct, 0, 90) / 100f);
                var p = info.InitiatorPlayer;
                if (p != null && IsRealPlayer(p))
                {
                    float d; st.dmg.TryGetValue(p.userID, out d);
                    st.dmg[p.userID] = d + info.damageTypes.Total();
                    st.lastHit[p.userID] = Time.realtimeSinceStartup;
                }
            }
            return null;
        }

        // Jugadores que están luchando contra el jefe: cerca de él o que le han pegado en el último minuto
        private List<BasePlayer> BossFighters(BossState st)
        {
            var pos = st.boss.transform.position; var now = Time.realtimeSinceStartup; var range = Mathf.Clamp(_ev.boss.scale.range, 20, 300);
            return BasePlayer.activePlayerList.Where(p => IsRealPlayer(p) && !p.IsDead() && (Vector3.Distance(p.transform.position, pos) <= range || (st.lastHit.ContainsKey(p.userID) && now - st.lastHit[p.userID] < 60f))).ToList();
        }

        private static float ArmorOf(BasePlayer p)
        {
            float a = 0f;
            foreach (var it in p.inventory.containerWear.itemList)
            {
                var w = it.info.GetComponent<ItemModWearable>();
                if (w != null) a += w.GetProtection(it, Rust.DamageType.Bullet);
            }
            return a;
        }

        private void NearbyMsg(Vector3 pos, string text)
        {
            foreach (var p in BasePlayer.activePlayerList) if (Vector3.Distance(p.transform.position, pos) < 200f) p.ChatMessage(text);
        }

        private void BossTick(BossState st)
        {
            if (st == null || st.boss == null || st.boss.IsDestroyed) return;
            try
            {
                var boss = st.boss; var pos = boss.transform.position; var ab = _ev.boss.abilities; var sc = _ev.boss.scale;
                var fighters = BossFighters(st);
                // Se adapta al grupo: número de jugadores y armadura total. Solo sube, nunca baja durante la pelea.
                if (sc.enabled && fighters.Count > 0)
                {
                    var armor = fighters.Sum(ArmorOf);
                    var mult = Mathf.Clamp(1f + sc.perPlayer * (fighters.Count - 1) + sc.perArmor * armor, 1f, Mathf.Clamp(sc.max, 1f, 20f));
                    if (mult > st.mult + 0.05f)
                    {
                        var oldMax = boss.MaxHealth(); var newMax = st.baseHealth * mult;
                        boss.SetMaxHealth(newMax);
                        boss.health = Mathf.Min(newMax, boss.health + (newMax - oldMax));
                        boss.SendNetworkUpdate();
                        if (mult >= st.mult + 0.25f) NearbyMsg(pos, EM("boss_scaled", st.name, mult.ToString("0.0"), fighters.Count));
                        st.mult = mult;
                    }
                }
                var pct = boss.health / Math.Max(1f, boss.MaxHealth()) * 100f;
                if (ab.rage && !st.rage && pct <= ab.rageBelow) { st.rage = true; NearbyMsg(pos, EM("boss_rage", st.name)); }
                if (ab.heal && !st.healed && pct <= ab.healBelow)
                {
                    st.healed = true;
                    boss.health = Mathf.Min(boss.MaxHealth(), boss.health + boss.MaxHealth() * Mathf.Clamp(ab.healPct, 1, 100) / 100f);
                    boss.SendNetworkUpdate();
                    NearbyMsg(pos, EM("boss_heal", st.name));
                }
                if (ab.summon && st.tier.summon)
                {
                    var thresholds = new[] { 75f, 50f, 25f };
                    while (st.summoned < thresholds.Length && pct <= thresholds[st.summoned])
                    {
                        st.summoned++;
                        for (var i = 0; i < Mathf.Clamp(ab.summonCount, 1, 6); i++)
                        {
                            var off = UnityEngine.Random.insideUnitCircle * 8f; Vector3 gp;
                            if (!OnNavMesh(pos + new Vector3(off.x, 0, off.y), 6f, out gp)) continue;
                            var g = SpawnScientist("roam", gp, _ev.boss.guardHealth * st.mult, "");
                            if (g != null) st.guards.Add(g);
                        }
                        NearbyMsg(pos, EM("boss_summon", st.name));
                    }
                }
                if (ab.grenades && st.tier.grenades && Time.realtimeSinceStartup >= st.nextGrenade)
                {
                    st.nextGrenade = Time.realtimeSinceStartup + Mathf.Clamp(ab.grenadeEvery, 5, 300);
                    var targets = fighters.Where(p => Vector3.Distance(p.transform.position, pos) < 40f && !p.IsBuildingAuthed() && !p.InSafeZone()).ToList();
                    if (targets.Count > 0)
                    {
                        var t = targets[UnityEngine.Random.Range(0, targets.Count)];
                        var off = UnityEngine.Random.insideUnitCircle * 2f;
                        var gpos = t.transform.position + new Vector3(off.x, 0.3f, off.y);
                        var gren = GameManager.server.CreateEntity(PrefabGrenade, gpos) as TimedExplosive;
                        if (gren != null)
                        {
                            gren.creatorEntity = boss;
                            gren.Spawn();
                            gren.SetFuse(3f);
                            var gid = gren.net.ID.Value;
                            _bossExplosives[gid] = st;
                            timer.Once(6f, () => _bossExplosives.Remove(gid));
                            t.ChatMessage(EM("boss_grenade", st.name));
                        }
                    }
                }
            }
            catch (Exception e) { PrintWarning("Boss: " + e.Message); }
        }

        private void OnEntityDeath(BaseCombatEntity entity, HitInfo info)
        {
            if (entity == null) return;
            QKill(entity, info);
            var z = entity as BaseCombatEntity;
            if (_zombies.Remove(z)) return;
            if (_bosses.Count == 0) return;
            if (entity is ScientistNPC) foreach (var b in _bosses) if (b.guards.Remove((ScientistNPC)entity)) return;
            var st = BossOf(entity);
            if (st == null) return;
            var pos = entity.transform.position;
            ulong top = 0; float best = 0;
            foreach (var kv in st.dmg) if (kv.Value > best) { best = kv.Value; top = kv.Key; }
            var topName = top != 0 ? (BasePlayer.FindAwakeOrSleeping(top.ToString())?.displayName ?? top.ToString()) : "?";
            SpawnBossCrate(pos, top, st.tier);
            PrintToChat(EM("boss_killed", st.name, topName));
            Emit("pve_event", new Dictionary<string, object> { { "kind", "boss_killed" }, { "name", st.name }, { "by", topName }, { "steamid", top.ToString() }, { "tier", st.tier.id } });
            EndBoss(st, false);
        }

        private void SpawnBossCrate(Vector3 pos, ulong top, BossTier tier)
        {
            if (_ev.boss.crate == "none") return;
            // Fácil: caja militar; extremo: caja hackeable; el resto, la que elegiste
            var kind = tier.id == "extreme" ? "hackable" : tier.id == "easy" && _ev.boss.loot.Count == 0 ? "military" : _ev.boss.crate;
            if (kind == "military")
            {
                var mc = GameManager.server.CreateEntity("assets/bundled/prefabs/radtown/crate_normal.prefab", pos + Vector3.up * 0.5f) as LootContainer;
                if (mc != null) { mc.Spawn(); if (top != 0 && _ev.boss.reserveMin > 0) _reserved[mc.net.ID.Value] = new Reserved { owner = top, until = Now() + _ev.boss.reserveMin * 60 }; }
                return;
            }
            var path = kind == "hackable" ? "assets/prefabs/deployable/chinooklockedcrate/codelockedhackablecrate.prefab" : "assets/bundled/prefabs/radtown/crate_elite.prefab";
            var crate = GameManager.server.CreateEntity(path, pos + Vector3.up * 0.5f) as LootContainer;
            if (crate == null) return;
            if (_ev.boss.loot.Count > 0) crate.initialLootSpawn = false;
            crate.Spawn();
            if (_ev.boss.loot.Count > 0)
            {
                crate.inventory.Clear();
                if (crate.inventory.capacity < _ev.boss.loot.Count) crate.inventory.capacity = Math.Min(48, _ev.boss.loot.Count);
                foreach (var it in _ev.boss.loot)
                {
                    var item = ItemManager.CreateByName(it.s, Math.Max(1, it.a));
                    if (item != null && !item.MoveToContainer(crate.inventory)) item.Remove();
                }
            }
            if (top != 0 && _ev.boss.reserveMin > 0) _reserved[crate.net.ID.Value] = new Reserved { owner = top, until = Now() + _ev.boss.reserveMin * 60 };
        }

        private object ReservedFor(BasePlayer p, BaseEntity e)
        {
            Reserved r;
            if (p == null || e == null || e.net == null || !_reserved.TryGetValue(e.net.ID.Value, out r)) return null;
            if (Now() > r.until) { _reserved.Remove(e.net.ID.Value); return null; }
            if (SameTeam(r.owner, p.userID)) return null;
            p.ChatMessage(EM("crate_reserved", Fmt(r.until - Now())));
            return false;
        }
        private object CanLootEntity(BasePlayer player, LootContainer container) { return ReservedFor(player, container); }
        private object CanHackCrate(BasePlayer player, HackableLockedCrate crate)
        {
            var r = ReservedFor(player, crate);
            if (r == null && IsRealPlayer(player)) QProgress(player, "loot", "hackable", 1);
            return r;
        }

        // ---- Zombis nocturnos ----
        private void ZombiesTick()
        {
            var z = _ev.zombies;
            _zombies.RemoveWhere(e => e == null || e.IsDestroyed);
            var night = TOD_Sky.Instance != null && TOD_Sky.Instance.IsNight;
            var forced = Now() < _zForceUntil;
            if (!forced && (!z.enabled || !(night || z.day)))
            {
                _zEligible = -1;
                if (_zombies.Count > 0) { foreach (var e in _zombies.ToList()) if (e != null && !e.IsDestroyed) e.Kill(); _zombies.Clear(); }
                return;
            }
            // Los que no tienen a nadie cerca desaparecen
            foreach (var e in _zombies.ToList())
                if (!BasePlayer.activePlayerList.Any(p => Vector3.Distance(p.transform.position, e.transform.position) < 150f)) { e.Kill(); _zombies.Remove(e); }
            _zEligible = 0; _zFails = 0;
            foreach (var p in BasePlayer.activePlayerList.ToList())
            {
                if (_zombies.Count >= Mathf.Clamp(z.max, 1, 200)) break;
                if (!IsRealPlayer(p) || p.IsDead() || p.IsSleeping() || p.InSafeZone() || (!z.nearBase && !forced && p.IsBuildingAuthed()) || p.isMounted) continue;
                _zEligible++;
                var near = _zombies.Count(e => Vector3.Distance(p.transform.position, e.transform.position) < z.maxDist + 30);
                for (var i = near; i < Mathf.Clamp(z.perPlayer, 1, 10) && _zombies.Count < z.max; i++)
                {
                    var dir = UnityEngine.Random.insideUnitCircle.normalized * UnityEngine.Random.Range(Mathf.Max(15, z.minDist), Mathf.Max(z.minDist + 5, z.maxDist));
                    Vector3 pos;
                    var at = p.transform.position + new Vector3(dir.x, 0, dir.y);
                    if (!OnNavMesh(at, 8f, out pos) && !OnGround(at, out pos)) { _zFails++; continue; }
                    var e = GameManager.server.CreateEntity(PrefabScarecrow, pos) as BaseCombatEntity;
                    if (e == null) return;
                    e.Spawn();
                    var hp = Mathf.Clamp(z.health, 10f, 5000f);
                    e.startHealth = hp; e.InitializeHealth(hp, hp);
                    _zombies.Add(e);
                }
            }
        }

        private void EventsTick()
        {
            try
            {
                foreach (var b in _bosses.ToList())
                {
                    if (b.boss == null || b.boss.IsDestroyed) { EndBoss(b, false); continue; }
                    if (b.marker != null && !b.marker.IsDestroyed) { b.marker.transform.position = b.boss.transform.position; b.marker.SendUpdate(); }
                    if (Now() > b.ends) EndBoss(b, true);
                }
                if (_bosses.Count == 0 && _ev.boss.enabled && Now() >= _nextBoss && BasePlayer.activePlayerList.Count > 0)
                {
                    StartBosses(true);
                    _nextBoss = Now() + Math.Max(10, _ev.boss.everyMin) * 60;
                }
                ZombiesTick();
                foreach (var k in _reserved.Where(kv => Now() > kv.Value.until).Select(kv => kv.Key).ToList()) _reserved.Remove(k);
            }
            catch (Exception e) { PrintWarning("Events: " + e.Message); }
        }

        private void UnloadEvents()
        {
            foreach (var st in _bosses.ToList()) { var b = st.boss; EndBoss(st, false); if (b != null && !b.IsDestroyed) b.Kill(); }
            foreach (var e in _zombies.ToList()) if (e != null && !e.IsDestroyed) e.Kill();
            _zombies.Clear();
        }

        // scrapwarden.events [json base64 | boss.start | boss.stop]: configuración y estado
        [ConsoleCommand("scrapwarden.events")]
        private void CmdEvents(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            string error = null;
            if (arg.HasArgs(1))
            {
                var a = arg.GetString(0);
                if (a == "boss.start") error = StartBosses(true);
                else if (a == "boss.stop") { if (_bosses.Count == 0) error = "boss_none"; else foreach (var b in _bosses.ToList()) EndBoss(b, true); }
                else if (a == "zombies.now") { _zForceUntil = Now() + 300; ZombiesTick(); }
                else if (a == "zombies.stop") { _zForceUntil = 0; foreach (var e in _zombies.ToList()) if (e != null && !e.IsDestroyed) e.Kill(); _zombies.Clear(); }
                else
                {
                    EventsConfig c;
                    try { c = JsonConvert.DeserializeObject<EventsConfig>(FromB64(a)); } catch { c = null; }
                    if (c == null) { arg.ReplyWith(Reply(new { error = "bad_events" })); return; }
                    FixEvents(c);
                    var wasEvery = _ev.boss.everyMin;
                    _ev = c;
                    Interface.Oxide.DataFileSystem.WriteObject(EventsFile, _ev);
                    if (_bosses.Count == 0 && c.boss.everyMin != wasEvery) _nextBoss = Now() + Math.Max(10, c.boss.everyMin) * 60;
                }
            }
            if (error != null) { arg.ReplyWith(Reply(new { error })); return; }
            var unknown = _ev.boss.loot.Where(it => ItemManager.FindItemDefinition(it.s) == null).Select(it => it.s).ToList();
            var bosses = _bosses.Where(b => b.boss != null && !b.boss.IsDestroyed).Select(b => (object)new { name = b.name, tier = b.tier.id, where = b.where, hp = Math.Round(b.boss.health), max = Math.Round(b.boss.MaxHealth()), guards = b.guards.Count(g => g != null && !g.IsDestroyed), mult = Math.Round(b.mult, 2), rage = b.rage, fighters = BossFighters(b).Count, endsIn = Math.Max(0, Math.Round(b.ends - Now())) }).ToList();
            arg.ReplyWith(Reply(new
            {
                ok = true, bosses, count = Mathf.Clamp(_ev.boss.count, 1, 10), nextBossIn = _bosses.Count == 0 && _ev.boss.enabled ? Math.Max(0, Math.Round(_nextBoss - Now())) : (double?)null,
                zombies = _zombies.Count(e => e != null && !e.IsDestroyed),
                night = TOD_Sky.Instance != null && TOD_Sky.Instance.IsNight,
                zForcedIn = Now() < _zForceUntil ? Math.Round(_zForceUntil - Now()) : 0,
                zEligible = _zEligible, zFails = _zFails, players = BasePlayer.activePlayerList.Count,
                unknown,
            }));
        }

        #endregion


        #region Partida privada: solo pueden entrar los invitados

        private class FriendsConfig
        {
            public bool enabled = false;
            public List<string> ids = new List<string>();
            public string msg = "";
        }
        private const string FriendsFile = "ScrapwardenBridge_friends";
        private FriendsConfig _friends = new FriendsConfig();
        private HashSet<string> _friendIds = new HashSet<string>();

        private void LoadFriends()
        {
            try { _friends = Interface.Oxide.DataFileSystem.ReadObject<FriendsConfig>(FriendsFile) ?? new FriendsConfig(); } catch { _friends = new FriendsConfig(); }
            if (_friends.ids == null) _friends.ids = new List<string>();
            _friendIds = new HashSet<string>(_friends.ids);
        }

        private bool Invited(ulong id)
        {
            if (!_friends.enabled) return true;
            if (_friendIds.Contains(id.ToString())) return true;
            // Los dueños y moderadores del servidor siempre pueden entrar
            return ServerUsers.Is(id, ServerUsers.UserGroup.Owner) || ServerUsers.Is(id, ServerUsers.UserGroup.Moderator);
        }

        private object CanUserLogin(string name, string id, string ipAddress)
        {
            ulong uid;
            if (!_friends.enabled || !ulong.TryParse(id, out uid) || Invited(uid)) return null;
            Emit("friends_denied", new Dictionary<string, object> { { "steamid", id }, { "name", name } });
            return string.IsNullOrEmpty(_friends.msg) ? "Private game" : _friends.msg;
        }

        [ConsoleCommand("scrapwarden.friends")]
        private void CmdFriends(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var kicked = 0;
            if (arg.HasArgs(1))
            {
                FriendsConfig c;
                try { c = JsonConvert.DeserializeObject<FriendsConfig>(FromB64(arg.GetString(0))); } catch { c = null; }
                if (c == null) { arg.ReplyWith(Reply(new { error = "bad_friends" })); return; }
                if (c.ids == null) c.ids = new List<string>();
                _friends = c; _friendIds = new HashSet<string>(c.ids);
                Interface.Oxide.DataFileSystem.WriteObject(FriendsFile, _friends);
                // Quien ya está dentro sin invitación sale al activar la partida privada
                if (_friends.enabled)
                    foreach (var p in BasePlayer.activePlayerList.ToList())
                        if (IsRealPlayer(p) && !Invited(p.userID)) { p.Kick(string.IsNullOrEmpty(_friends.msg) ? "Private game" : _friends.msg); kicked++; }
            }
            arg.ReplyWith(Reply(new { ok = true, enabled = _friends.enabled, count = _friendIds.Count, kicked }));
        }

        #endregion


        #region Misiones: Quest House, progreso, recompensas y tienda de puntos

        private class QuestDef
        {
            public string id, title, desc = "", type, target = "", period = "daily";   // type: gather craft kill loot visit deliver
            public int amount = 1, points = 0, cooldownH = 24;
            public List<LootItem> items = new List<LootItem>();
            public string kit = "", group = ""; public int groupDays = 0;
            public double ends;      // unix s; 0 = no caduca
        }
        private class QuestHouse { public string name = "Quest House"; public float x, y, z, ry; }
        private class QuestShopItem { public string s; public int a = 1; public int price = 10; }
        private class QuestsConfig
        {
            public bool enabled = false;
            public int maxActive = 3;
            public bool claimAtHouse = true;
            public List<QuestHouse> houses = new List<QuestHouse>();
            public List<QuestDef> list = new List<QuestDef>();
            public List<QuestShopItem> shop = new List<QuestShopItem>();
            public Dictionary<string, string> msg = new Dictionary<string, string>();
        }
        private class PlayerQuests
        {
            public int points;
            public Dictionary<string, int> active = new Dictionary<string, int>();    // id -> progreso
            public Dictionary<string, double> done = new Dictionary<string, double>(); // id -> cuándo se reclamó
            public HashSet<ulong> looted = new HashSet<ulong>();                       // cajas ya contadas
        }
        private class QuestsData { public Dictionary<ulong, PlayerQuests> players = new Dictionary<ulong, PlayerQuests>(); }
        private class QUi { public string tab = "quests"; public int page; }

        private const string QuestsFile = "ScrapwardenBridge_quests";
        private const string QuestsDataFile = "ScrapwardenBridge_quests_data";
        private const string QRoot = "swq.root";
        private const string PrefabQuestNpc = "assets/prefabs/npc/bandit/shopkeepers/bandit_conversationalist.prefab";
        private QuestsConfig _q = new QuestsConfig();
        private QuestsData _qd = new QuestsData();
        private readonly Dictionary<ulong, int> _qNpcs = new Dictionary<ulong, int>();   // net id -> índice de la casa
        private readonly List<BaseEntity> _qNpcList = new List<BaseEntity>();
        private readonly Dictionary<ulong, QUi> _qUi = new Dictionary<ulong, QUi>();
        private bool _qDirty;

        private string QM(string key, params object[] args)
        {
            string t;
            if (_q.msg == null || !_q.msg.TryGetValue(key, out t) || string.IsNullOrEmpty(t)) t = key;
            for (var i = 0; i < args.Length; i++) t = t.Replace("{" + i + "}", Convert.ToString(args[i]));
            return t;
        }

        private void LoadQuests()
        {
            try { _q = Interface.Oxide.DataFileSystem.ReadObject<QuestsConfig>(QuestsFile) ?? new QuestsConfig(); } catch { _q = new QuestsConfig(); }
            try { _qd = Interface.Oxide.DataFileSystem.ReadObject<QuestsData>(QuestsDataFile) ?? new QuestsData(); } catch { _qd = new QuestsData(); }
            FixQuests(_q);
            if (_qd.players == null) _qd.players = new Dictionary<ulong, PlayerQuests>();
            SpawnHouses();
            timer.Every(5f, QVisitTick);
            timer.Every(60f, () => { if (_qDirty) SaveQuestsData(); });
        }
        private static void FixQuests(QuestsConfig c)
        {
            if (c.houses == null) c.houses = new List<QuestHouse>();
            if (c.list == null) c.list = new List<QuestDef>();
            if (c.shop == null) c.shop = new List<QuestShopItem>();
            if (c.msg == null) c.msg = new Dictionary<string, string>();
            foreach (var q in c.list) { if (q.items == null) q.items = new List<LootItem>(); if (q.target == null) q.target = ""; }
        }
        private void SaveQuestsData() { _qDirty = false; Interface.Oxide.DataFileSystem.WriteObject(QuestsDataFile, _qd); }

        private PlayerQuests PQ(ulong id)
        {
            PlayerQuests pq;
            if (!_qd.players.TryGetValue(id, out pq)) { pq = new PlayerQuests(); _qd.players[id] = pq; }
            if (pq.active == null) pq.active = new Dictionary<string, int>();
            if (pq.done == null) pq.done = new Dictionary<string, double>();
            if (pq.looted == null) pq.looted = new HashSet<ulong>();
            return pq;
        }

        private QuestDef QFind(string id) { return _q.list.FirstOrDefault(x => x.id == id && (x.ends <= 0 || x.ends > Now())); }
        private List<QuestDef> QAvailable() { return _q.list.Where(x => x.ends <= 0 || x.ends > Now()).ToList(); }

        // ---- Encargados de la Quest House ----
        private void SpawnHouses()
        {
            foreach (var e in _qNpcList) if (e != null && !e.IsDestroyed) e.Kill();
            _qNpcList.Clear(); _qNpcs.Clear();
            if (!_q.enabled) return;
            for (var i = 0; i < _q.houses.Count; i++)
            {
                var h = _q.houses[i];
                var npc = GameManager.server.CreateEntity(PrefabQuestNpc, new Vector3(h.x, h.y, h.z), Quaternion.Euler(0, h.ry, 0)) as BasePlayer;
                if (npc == null) continue;
                npc.enableSaving = false;
                npc.Spawn();
                npc.displayName = string.IsNullOrEmpty(h.name) ? "Quest House" : h.name;
                npc.SendNetworkUpdate();
                _qNpcs[npc.net.ID.Value] = i; _qNpcList.Add(npc);
            }
        }

        private object OnNpcConversationStart(NPCTalking npc, BasePlayer player, ConversationData data)
        {
            if (npc == null || npc.net == null || !_qNpcs.ContainsKey(npc.net.ID.Value)) return null;
            NextTick(() => QOpen(player));
            return false;
        }

        private bool AtHouse(BasePlayer p)
        {
            if (_q.houses.Count == 0) return true;
            foreach (var h in _q.houses) if (Vector3.Distance(p.transform.position, new Vector3(h.x, h.y, h.z)) <= 10f) return true;
            return false;
        }

        // ---- Progreso ----
        private void QProgress(BasePlayer p, string type, string target, int amount)
        {
            if (!_q.enabled || p == null || amount <= 0) return;
            PlayerQuests pq;
            if (!_qd.players.TryGetValue(p.userID, out pq) || pq.active.Count == 0) return;
            foreach (var id in pq.active.Keys.ToList())
            {
                var q = QFind(id);
                if (q == null || q.type != type) continue;
                if (!string.IsNullOrEmpty(q.target) && q.target != "any" && !string.Equals(q.target, target, StringComparison.OrdinalIgnoreCase)) continue;
                var before = pq.active[id];
                if (before >= q.amount) continue;
                var now = Math.Min(q.amount, before + amount);
                pq.active[id] = now; _qDirty = true;
                if (now >= q.amount) p.ChatMessage(QM("q_ready", q.title));
                else if (q.amount >= 10 && (now * 4 / q.amount) > (before * 4 / q.amount)) p.ChatMessage(QM("q_progress", q.title, now, q.amount));
            }
        }

        private void OnItemCraftFinished(ItemCraftTask task, Item item, ItemCrafter crafter)
        {
            var p = crafter?.owner;
            if (p != null && item != null && IsRealPlayer(p)) { QProgress(p, "craft", item.info.shortname, item.amount); SkCrafted(p, task); }
        }

        private void OnLootEntity(BasePlayer player, BaseEntity entity)
        {
            var lc = entity as LootContainer;
            if (lc == null || lc.net == null || !IsRealPlayer(player) || lc is HackableLockedCrate) return;
            var pq = PQ(player.userID);
            if (!pq.looted.Add(lc.net.ID.Value)) return;
            if (pq.looted.Count > 3000) pq.looted.Clear();
            QProgress(player, "loot", "crate", 1);
            var sub = LootSub(lc.ShortPrefabName); if (sub != null) QProgress(player, "loot", sub, 1);
            SkLooted(player, lc);
        }

        private void QKill(BaseCombatEntity entity, HitInfo info)
        {
            if (!_q.enabled) return;
            var p = info?.InitiatorPlayer;
            if (entity is PatrolHelicopter || entity is BradleyAPC)
            {
                if (p == null && entity.lastAttacker is BasePlayer) p = (BasePlayer)entity.lastAttacker;
                if (p != null && IsRealPlayer(p)) { QProgress(p, "kill", entity is BradleyAPC ? "bradley" : "heli", 1); SkXp(p, entity is BradleyAPC ? _sk.xp.bradley : _sk.xp.heli, null); }
                return;
            }
            if (p == null || !IsRealPlayer(p) || entity == p) return;
            string kind = null;
            var lc = entity as LootContainer;
            if (lc != null)
            {
                if (lc.ShortPrefabName.Contains("barrel")) { QProgress(p, "loot", "barrel", 1); if (lc.ShortPrefabName.StartsWith("oil_barrel")) QProgress(p, "loot", "oilbarrel", 1); SkXp(p, _sk.xp.barrel, null); }
                return;
            }
            if (_bosses.Count > 0 && BossOf(entity) != null) kind = "boss";
            else if (_zombies.Contains(entity) || entity is ScarecrowNPC) kind = "zombie";
            else if (entity is BaseAnimalNPC || entity.GetType().Name.EndsWith("Animal") || entity is BaseNpc || entity is SimpleShark) kind = "animal";
            else if (entity is BasePlayer && ((BasePlayer)entity).IsNpc) kind = "npc";
            if (kind == null) return;
            SkXp(p, kind == "boss" ? _sk.xp.boss : kind == "zombie" ? _sk.xp.zombie : kind == "animal" ? _sk.xp.animal : _sk.xp.npc, null);
            QProgress(p, "kill", kind, 1);
            if (kind == "zombie" || kind == "boss") QProgress(p, "kill", "npc", 1);
            foreach (var sub in KillSubs(entity)) QProgress(p, "kill", sub, 1);
        }

        // Tipos concretos de enemigo para las misiones (por el nombre del prefab de Rust)
        private static IEnumerable<string> KillSubs(BaseEntity e)
        {
            var n = (e.ShortPrefabName ?? "").ToLowerInvariant();
            if (n.Contains("tunneldweller")) { yield return "tunnel"; yield break; }
            if (n.Contains("underwaterdweller")) { yield return "underwater"; yield break; }
            if (n.Contains("scientistnpc"))
            {
                yield return "scientist";
                if (n.Contains("heavy")) yield return "heavy";
                else if (n.Contains("oilrig")) yield return "oilrig";
                else if (n.Contains("cargo")) yield return "cargo";
                else if (n.Contains("patrol")) yield return "patrol";
                yield break;
            }
            if (n.StartsWith("polarbear")) yield return "polarbear";
            else if (n.StartsWith("bear")) yield return "bear";
            else if (n.StartsWith("wolf")) yield return "wolf";
            else if (n.StartsWith("boar")) yield return "boar";
            else if (n.StartsWith("stag")) yield return "stag";
            else if (n.StartsWith("chicken")) yield return "chicken";
            else if (n.Contains("shark")) yield return "shark";
        }

        // Tipos concretos de caja para las misiones
        private static string LootSub(string name)
        {
            var n = (name ?? "").ToLowerInvariant();
            if (n.StartsWith("crate_normal_2_food") || n.StartsWith("crate_food") || n == "foodbox") return "food";
            if (n.StartsWith("crate_normal_2_medical") || n == "crate_medical") return "medical";
            if (n == "crate_normal_2") return "common";
            if (n == "crate_normal") return "military";
            if (n.StartsWith("crate_elite")) return "elite";
            if (n.StartsWith("crate_tools")) return "tools";
            if (n.StartsWith("crate_basic")) return "basic";
            if (n.StartsWith("crate_underwater")) return "underwater";
            if (n == "crate_ammunition") return "ammo";
            if (n == "crate_mine") return "mine";
            if (n == "supply_drop") return "supply";
            if (n == "heli_crate") return "helicrate";
            if (n == "bradley_crate") return "bradleycrate";
            if (n.StartsWith("minecart")) return "minecart";
            if (n.StartsWith("vehicle_parts")) return "vehicle";
            if (n.StartsWith("trash-pile")) return "trash";
            return null;
        }

        // Visitar monumentos: se comprueba cada 5 s la posición de quien tenga misiones de visita
        private void QVisitTick()
        {
            if (!_q.enabled || TerrainMeta.Path == null) return;
            foreach (var p in BasePlayer.activePlayerList)
            {
                PlayerQuests pq;
                if (!_qd.players.TryGetValue(p.userID, out pq) || pq.active.Count == 0) continue;
                foreach (var id in pq.active.Keys.ToList())
                {
                    var q = QFind(id);
                    if (q == null || q.type != "visit" || pq.active[id] >= q.amount) continue;
                    foreach (var m in TerrainMeta.Path.Monuments)
                    {
                        if (m == null) continue;
                        var nm = m.displayPhrase?.english ?? m.name;
                        if (nm.IndexOf(q.target, StringComparison.OrdinalIgnoreCase) < 0 && m.name.IndexOf(q.target, StringComparison.OrdinalIgnoreCase) < 0) continue;
                        if (Vector3.Distance(p.transform.position, m.transform.position) < 90f) { QProgress(p, "visit", q.target, q.amount); break; }
                    }
                }
            }
        }

        // ---- Acciones ----
        private string QState(PlayerQuests pq, QuestDef q)
        {
            int prog;
            if (pq.active.TryGetValue(q.id, out prog)) return q.type == "deliver" ? "deliver" : prog >= q.amount ? "ready" : "active";
            double done;
            if (pq.done.TryGetValue(q.id, out done))
            {
                if (q.period != "repeat" || Now() - done < Math.Max(1, q.cooldownH) * 3600) return "done";
            }
            return "open";
        }

        private void QAccept(BasePlayer p, QuestDef q)
        {
            var pq = PQ(p.userID);
            if (_q.claimAtHouse && !AtHouse(p)) { p.ChatMessage(QM("q_go_house")); return; }
            if (QState(pq, q) != "open") return;
            if (pq.active.Count >= Math.Max(1, _q.maxActive)) { p.ChatMessage(QM("q_max", _q.maxActive)); return; }
            pq.active[q.id] = 0; _qDirty = true;
            p.ChatMessage(QM("q_accepted", q.title));
        }

        private void QClaim(BasePlayer p, QuestDef q)
        {
            var pq = PQ(p.userID);
            if (_q.claimAtHouse && !AtHouse(p)) { p.ChatMessage(QM("q_go_house")); return; }
            var st = QState(pq, q);
            if (st == "deliver")
            {
                var def = ItemManager.FindItemDefinition(q.target);
                if (def == null) return;
                var have = p.inventory.GetAmount(def.itemid);
                if (have < q.amount) { p.ChatMessage(QM("q_need", q.amount - have, def.displayName.english)); return; }
                p.inventory.Take(null, def.itemid, q.amount);
            }
            else if (st != "ready") return;
            pq.active.Remove(q.id); pq.done[q.id] = Now(); pq.points += Math.Max(0, q.points); _qDirty = true;
            foreach (var it in q.items) { var item = ItemManager.CreateByName(it.s, Math.Max(1, it.a)); if (item != null) p.GiveItem(item); }
            if (!string.IsNullOrEmpty(q.kit)) { var k = _ex.kits.FirstOrDefault(x => string.Equals(x.name, q.kit, StringComparison.OrdinalIgnoreCase)); if (k != null) GiveKit(p, k); }
            p.ChatMessage(QM("q_done", q.title, q.points));
            SkXp(p, q.points * _sk.xp.questPerPoint, null);
            Emit("quest_done", new Dictionary<string, object> { { "steamid", p.UserIDString }, { "name", p.displayName }, { "quest", q.title }, { "qid", q.id }, { "points", q.points }, { "group", q.group ?? "" }, { "groupDays", q.groupDays } });
        }

        private void QBuy(BasePlayer p, int idx)
        {
            if (idx < 0 || idx >= _q.shop.Count) return;
            if (_q.claimAtHouse && !AtHouse(p)) { p.ChatMessage(QM("q_go_house")); return; }
            var it = _q.shop[idx]; var pq = PQ(p.userID);
            if (pq.points < it.price) { p.ChatMessage(QM("q_no_points", it.price - pq.points)); return; }
            var item = ItemManager.CreateByName(it.s, Math.Max(1, it.a));
            if (item == null) return;
            pq.points -= it.price; _qDirty = true;
            p.GiveItem(item);
            p.ChatMessage(QM("q_bought", item.info.displayName.english, it.a, pq.points));
        }

        // ---- Ventana del juego ----
        private string QTypeLabel(QuestDef q) { return QM("t_" + q.type); }
        private string QTargetLabel(QuestDef q)
        {
            if (q.type == "kill" || q.type == "loot") return QM("k_" + q.target);
            if (q.type == "visit") return q.target;
            var def = ItemManager.FindItemDefinition(q.target);
            return def != null ? def.displayName.english : q.target;
        }

        private void QOpen(BasePlayer p)
        {
            if (p == null || !_q.enabled) return;
            if (!_qUi.ContainsKey(p.userID)) _qUi[p.userID] = new QUi();
            QDraw(p);
        }

        private void QDraw(BasePlayer p)
        {
            QUi ui; if (!_qUi.TryGetValue(p.userID, out ui)) return;
            var pq = PQ(p.userID); var here = AtHouse(p);
            CuiHelper.DestroyUi(p, QRoot);
            var c = new CuiElementContainer();
            c.Add(new CuiPanel { Image = { Color = "0 0 0 0.55" }, RectTransform = { AnchorMin = "0 0", AnchorMax = "1 1" }, CursorEnabled = true }, "Overlay", QRoot);
            UiBox(c, QRoot, "swq.win", CBg, 0.2f, 0.14f, 0.8f, 0.86f);
            UiText(c, "swq.win", QM("ui_title"), 20, CText, TextAnchor.MiddleLeft, 0.03f, 0.91f, 0.5f, 0.98f);
            UiText(c, "swq.win", QM("ui_points", pq.points), 14, "0.88 0.66 0.23 1", TextAnchor.MiddleRight, 0.5f, 0.91f, 0.86f, 0.98f);
            UiBtn(c, "swq.win", "✕", "swq.ui close", COxide, 0.92f, 0.925f, 0.975f, 0.975f, 14);
            UiBtn(c, "swq.win", QM("ui_tab_quests"), "swq.ui tab quests", ui.tab == "quests" ? CPatina : CSteel, 0.03f, 0.84f, 0.2f, 0.895f);
            if (_q.shop.Count > 0) UiBtn(c, "swq.win", QM("ui_tab_shop"), "swq.ui tab shop", ui.tab == "shop" ? CPatina : CSteel, 0.21f, 0.84f, 0.38f, 0.895f);
            if (!here) UiText(c, "swq.win", QM("ui_far"), 11, CMuted, TextAnchor.MiddleRight, 0.4f, 0.84f, 0.97f, 0.895f);
            const int per = 6;
            if (ui.tab == "shop")
            {
                var items = _q.shop;
                ui.page = Mathf.Clamp(ui.page, 0, Math.Max(0, (items.Count - 1) / per));
                for (var i = 0; i < per && ui.page * per + i < items.Count; i++)
                {
                    var idx = ui.page * per + i; var it = items[idx];
                    var def = ItemManager.FindItemDefinition(it.s);
                    float y1 = 0.82f - i * 0.12f, y0 = y1 - 0.105f;
                    UiBox(c, "swq.win", "swq.r" + i, CRow, 0.03f, y0, 0.97f, y1);
                    UiText(c, "swq.r" + i, (def != null ? def.displayName.english : it.s) + "  x" + it.a, 14, CText, TextAnchor.MiddleLeft, 0.02f, 0f, 0.6f, 1f);
                    UiText(c, "swq.r" + i, QM("ui_price", it.price), 13, "0.88 0.66 0.23 1", TextAnchor.MiddleRight, 0.6f, 0f, 0.78f, 1f);
                    UiBtn(c, "swq.r" + i, QM("ui_buy"), "swq.ui buy " + idx, pq.points >= it.price && here ? CPatina : CSteel, 0.8f, 0.18f, 0.98f, 0.82f);
                }
                QPager(c, ui, items.Count, per);
            }
            else
            {
                var list = QAvailable().OrderBy(q => QState(pq, q) == "ready" || QState(pq, q) == "deliver" ? 0 : QState(pq, q) == "active" ? 1 : QState(pq, q) == "open" ? 2 : 3).ToList();
                ui.page = Mathf.Clamp(ui.page, 0, Math.Max(0, (list.Count - 1) / per));
                if (list.Count == 0) UiText(c, "swq.win", QM("ui_empty"), 14, CMuted, TextAnchor.MiddleCenter, 0.05f, 0.4f, 0.95f, 0.6f);
                for (var i = 0; i < per && ui.page * per + i < list.Count; i++)
                {
                    var q = list[ui.page * per + i]; var st = QState(pq, q);
                    float y1 = 0.82f - i * 0.12f, y0 = y1 - 0.105f;
                    UiBox(c, "swq.win", "swq.r" + i, st == "ready" || st == "deliver" ? CRowSel : CRow, 0.03f, y0, 0.97f, y1);
                    var tag = q.period == "weekly" ? QM("ui_weekly") : q.period == "daily" ? QM("ui_daily") : "";
                    UiText(c, "swq.r" + i, "<b>" + q.title + "</b>  <size=11><color=#9aa4ad>" + tag + "</color></size>", 14, CText, TextAnchor.UpperLeft, 0.02f, 0.45f, 0.62f, 0.95f);
                    var goal = QTypeLabel(q) + ": " + QTargetLabel(q) + " x" + q.amount;
                    int prog; pq.active.TryGetValue(q.id, out prog);
                    if (st == "active" || st == "ready") goal += "   (" + prog + "/" + q.amount + ")";
                    UiText(c, "swq.r" + i, goal, 11, CMuted, TextAnchor.LowerLeft, 0.02f, 0.06f, 0.62f, 0.5f);
                    var reward = (q.points > 0 ? q.points + " pts" : "") + (q.items.Count > 0 ? (q.points > 0 ? " + " : "") + string.Join(", ", q.items.Take(2).Select(x => x.a + " " + (ItemManager.FindItemDefinition(x.s)?.displayName.english ?? x.s)).ToArray()) : "") + (string.IsNullOrEmpty(q.kit) ? "" : " + kit " + q.kit) + (string.IsNullOrEmpty(q.group) ? "" : " + " + q.group.ToUpperInvariant() + (q.groupDays > 0 ? " " + q.groupDays + "d" : ""));
                    UiText(c, "swq.r" + i, reward, 11, "0.88 0.66 0.23 1", TextAnchor.MiddleRight, 0.6f, 0f, 0.78f, 1f);
                    if (st == "open") UiBtn(c, "swq.r" + i, QM("ui_accept"), "swq.ui accept " + q.id, here ? CPatina : CSteel, 0.8f, 0.18f, 0.98f, 0.82f);
                    else if (st == "ready" || st == "deliver") UiBtn(c, "swq.r" + i, QM(st == "deliver" ? "ui_deliver" : "ui_claim"), "swq.ui claim " + q.id, here ? CAmber : CSteel, 0.8f, 0.18f, 0.98f, 0.82f);
                    else if (st == "active") UiBtn(c, "swq.r" + i, QM("ui_abandon"), "swq.ui abandon " + q.id, CSteel, 0.8f, 0.18f, 0.98f, 0.82f);
                    else UiText(c, "swq.r" + i, QM("ui_done"), 12, CMuted, TextAnchor.MiddleCenter, 0.8f, 0f, 0.98f, 1f);
                }
                QPager(c, ui, list.Count, per);
            }
            CuiHelper.AddUi(p, c);
        }

        private void QPager(CuiElementContainer c, QUi ui, int total, int per)
        {
            var pages = Math.Max(1, (total + per - 1) / per);
            if (pages <= 1) return;
            UiBtn(c, "swq.win", "‹", "swq.ui page " + (ui.page - 1), CSteel, 0.38f, 0.035f, 0.45f, 0.085f, 14);
            UiText(c, "swq.win", (ui.page + 1) + " / " + pages, 12, CMuted, TextAnchor.MiddleCenter, 0.45f, 0.035f, 0.55f, 0.085f);
            UiBtn(c, "swq.win", "›", "swq.ui page " + (ui.page + 1), CSteel, 0.55f, 0.035f, 0.62f, 0.085f, 14);
        }

        [ConsoleCommand("swq.ui")]
        private void CmdQuestUi(ConsoleSystem.Arg arg)
        {
            var p = arg.Player();
            if (p == null || !_q.enabled) return;
            QUi ui; if (!_qUi.TryGetValue(p.userID, out ui)) { ui = new QUi(); _qUi[p.userID] = ui; }
            var a = arg.GetString(0); var v = arg.GetString(1);
            switch (a)
            {
                case "close": CuiHelper.DestroyUi(p, QRoot); _qUi.Remove(p.userID); return;
                case "tab": ui.tab = v == "shop" ? "shop" : "quests"; ui.page = 0; break;
                case "page": int pg; if (int.TryParse(v, out pg)) ui.page = pg; break;
                case "accept": { var q = QFind(v); if (q != null) QAccept(p, q); break; }
                case "claim": { var q = QFind(v); if (q != null) QClaim(p, q); break; }
                case "abandon": { var pq = PQ(p.userID); if (pq.active.Remove(v)) { _qDirty = true; p.ChatMessage(QM("q_abandoned")); } break; }
                case "buy": int idx; if (int.TryParse(v, out idx)) QBuy(p, idx); break;
            }
            QDraw(p);
        }

        [ChatCommand("quest")]
        private void ChatQuest(BasePlayer player, string command, string[] args)
        {
            if (!_q.enabled) { player.ChatMessage(M("off")); return; }
            QOpen(player);
        }

        private void UnloadQuests()
        {
            foreach (var p in BasePlayer.activePlayerList) CuiHelper.DestroyUi(p, QRoot);
            foreach (var e in _qNpcList) if (e != null && !e.IsDestroyed) e.Kill();
            if (_qDirty) SaveQuestsData();
        }

        // ---- Desde el panel ----
        // scrapwarden.quests <json base64>             configuración (casas, misiones, tienda, textos)
        // scrapwarden.quests house.here <steamid> <nombre en base64>   pone una Quest House donde está ese jugador
        // scrapwarden.quests stats                     puntos y misiones hechas
        // scrapwarden.quests points <steamid> <n>      suma o resta puntos
        [ConsoleCommand("scrapwarden.quests")]
        private void CmdQuests(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var a = arg.GetString(0);
            if (a == "house.here")
            {
                var bp = BasePlayer.Find(arg.GetString(1));
                if (bp == null) { arg.ReplyWith(Reply(new { error = "player_not_found" })); return; }
                var pos = bp.transform.position;
                arg.ReplyWith(Reply(new { ok = true, house = new { x = Math.Round(pos.x, 2), y = Math.Round(pos.y, 2), z = Math.Round(pos.z, 2), ry = Math.Round(bp.eyes.rotation.eulerAngles.y + 180f, 1), grid = Grid(pos) } }));
                return;
            }
            if (a == "points")
            {
                ulong id; int n;
                if (!ulong.TryParse(arg.GetString(1), out id) || !int.TryParse(arg.GetString(2), out n)) { arg.ReplyWith(Reply(new { error = "bad_id" })); return; }
                var pq = PQ(id); pq.points = Math.Max(0, pq.points + n); _qDirty = true;
                arg.ReplyWith(Reply(new { ok = true, points = pq.points }));
                return;
            }
            if (!string.IsNullOrEmpty(a) && a != "stats")
            {
                QuestsConfig c;
                try { c = JsonConvert.DeserializeObject<QuestsConfig>(FromB64(a)); } catch { c = null; }
                if (c == null) { arg.ReplyWith(Reply(new { error = "bad_quests" })); return; }
                FixQuests(c);
                var housesChanged = JsonConvert.SerializeObject(c.houses) != JsonConvert.SerializeObject(_q.houses) || c.enabled != _q.enabled;
                _q = c;
                Interface.Oxide.DataFileSystem.WriteObject(QuestsFile, _q);
                // Misiones que ya no existen se quitan de las activas
                var ids = new HashSet<string>(_q.list.Select(x => x.id));
                foreach (var pq in _qd.players.Values) foreach (var k in pq.active.Keys.Where(k => !ids.Contains(k)).ToList()) { pq.active.Remove(k); _qDirty = true; }
                if (housesChanged) SpawnHouses();
            }
            var unknown = _q.list.SelectMany(q => q.items.Select(i => i.s).Concat((q.type == "gather" || q.type == "craft" || q.type == "deliver") && !string.IsNullOrEmpty(q.target) && q.target != "any" ? new[] { q.target } : new string[0]))
                .Concat(_q.shop.Select(x => x.s)).Where(sn => ItemManager.FindItemDefinition(sn) == null).Distinct().ToList();
            var top = _qd.players.OrderByDescending(kv => kv.Value.points).Take(10).Select(kv => new { steamid = kv.Key.ToString(), points = kv.Value.points, done = kv.Value.done.Count, active = kv.Value.active.Count }).ToList();
            arg.ReplyWith(Reply(new { ok = true, houses = _qNpcList.Count(e => e != null && !e.IsDestroyed), players = _qd.players.Count, completed = _qd.players.Values.Sum(x => x.done.Count), top, unknown }));
        }

        #endregion


        #region Habilidades: experiencia, niveles y árboles de mejoras

        private class SkNode { public string id; public string tree; public int tier = 1; public int max = 5; public float per = 5f; public int cost = 1; public bool on = true; public string icon = ""; public string effect = ""; public string name = ""; public string desc = ""; }
        private class SkXpCfg
        {
            public float gatherPer100 = 1f, craft = 2f, npc = 10f, zombie = 6f, animal = 6f, boss = 150f, heli = 300f, bradley = 300f, crate = 3f, barrel = 1f, questPerPoint = 2f;
        }
        private class SkillsConfig
        {
            public bool enabled = false;
            public int maxLevel = 50;
            public float baseXp = 100f, growth = 1.2f;
            public int pointsPerLevel = 1;
            public int tierPoints = 5;          // puntos en el árbol para desbloquear el siguiente nivel de nodos
            public int resetCost = 100;         // chatarra para reiniciar los puntos
            public bool resetOnWipe = true;
            public int extraScrap = 10;         // chatarra extra que da «Ojo para la chatarra»
            public int reviveCooldown = 15;     // minutos entre dos «Segunda oportunidad»
            public float reviveHealth = 30f;    // vida con la que te levantas
            public SkXpCfg xp = new SkXpCfg();
            public List<SkNode> nodes = new List<SkNode>();
            public Dictionary<string, string> msg = new Dictionary<string, string>();
        }
        private class SkPlayer { public float xp; public int level = 0; public int points; public Dictionary<string, int> ranks = new Dictionary<string, int>(); }
        private class SkillsData { public Dictionary<ulong, SkPlayer> players = new Dictionary<ulong, SkPlayer>(); }

        private static readonly string[] SkTrees = { "gather", "craft", "combat", "survival", "loot" };
        private static readonly Dictionary<string, string> SkTreeIcons = new Dictionary<string, string> { { "gather", "hatchet" }, { "craft", "workbench1" }, { "combat", "rifle.ak" }, { "survival", "syringe.medical" }, { "loot", "box.wooden.large" } };
        private static readonly Dictionary<string, string> SkNodeIcons = new Dictionary<string, string>
        {
            { "wood", "hatchet" }, { "ore", "pickaxe" }, { "double", "jackhammer" }, { "speed", "workbench2" }, { "refund", "box.repair.bench" },
            { "dmg", "rifle.ak" }, { "armor", "metal.plate.torso" }, { "bleed", "bandage" }, { "food", "apple" }, { "rad", "hazmatsuit" }, { "fall", "parachute" },
            { "scrap", "scrap" }, { "skin", "knife.bone" },
            { "smelt", "furnace" }, { "instant", "workbench3" }, { "lifesteal", "blood" }, { "regen", "largemedkit" }, { "revive", "syringe.medical" }, { "jackpot", "supply.signal" },
        };
        private static string Eff(SkNode n) { return string.IsNullOrEmpty(n.effect) ? n.id : n.effect; }
        private string SkName(SkNode n) { return !string.IsNullOrEmpty(n.name) ? n.name : KM("n_" + n.id); }
        private string SkDesc(SkNode n, int r)
        {
            var b = n.per * Math.Min(r, n.max);
            return !string.IsNullOrEmpty(n.desc) ? n.desc.Replace("{0}", n.per.ToString()).Replace("{1}", b.ToString()) : KM("d_" + Eff(n), n.per, b);
        }
        private string SkIcon(SkNode n) { string d; return !string.IsNullOrEmpty(n.icon) ? n.icon : SkNodeIcons.TryGetValue(Eff(n), out d) ? d : "scrap"; }

        // Icono de un objeto de Rust (el mismo que en el inventario); si no existe, no se dibuja nada
        private static void UiIcon(CuiElementContainer c, string parent, string shortname, float x0, float y0, float x1, float y1, string tint = "1 1 1 1")
        {
            var def = ItemManager.FindItemDefinition(shortname ?? "");
            if (def == null) return;
            c.Add(new CuiElement { Parent = parent, Components = { new CuiImageComponent { ItemId = def.itemid, Color = tint }, new CuiRectTransformComponent { AnchorMin = A(x0, y0), AnchorMax = A(x1, y1) } } });
        }
        private static List<SkNode> SkDefaultNodes()
        {
            return new List<SkNode>
            {
                new SkNode { id = "wood", tree = "gather", per = 5 }, new SkNode { id = "ore", tree = "gather", per = 5 }, new SkNode { id = "double", tree = "gather", tier = 2, per = 2 },
                new SkNode { id = "speed", tree = "craft", per = 6 }, new SkNode { id = "refund", tree = "craft", tier = 2, per = 3 },
                new SkNode { id = "dmg", tree = "combat", per = 4 }, new SkNode { id = "armor", tree = "combat", per = 3 }, new SkNode { id = "bleed", tree = "combat", tier = 2, max = 3, per = 15 },
                new SkNode { id = "food", tree = "survival", per = 2 }, new SkNode { id = "rad", tree = "survival", per = 8 }, new SkNode { id = "fall", tree = "survival", tier = 2, per = 10 },
                new SkNode { id = "scrap", tree = "loot", per = 4 }, new SkNode { id = "skin", tree = "loot", per = 6 },
                new SkNode { id = "regen", tree = "survival", tier = 2, max = 3, per = 1 },
                // Definitivas (escalón 3)
                new SkNode { id = "smelt", tree = "gather", tier = 3, max = 1, per = 100, cost = 3 }, new SkNode { id = "instant", tree = "craft", tier = 3, max = 1, per = 25, cost = 3 },
                new SkNode { id = "lifesteal", tree = "combat", tier = 3, max = 1, per = 10, cost = 3 }, new SkNode { id = "revive", tree = "survival", tier = 3, max = 1, per = 100, cost = 3 },
                new SkNode { id = "jackpot", tree = "loot", tier = 3, max = 1, per = 15, cost = 3 },
            };
        }

        private const string SkillsFile = "ScrapwardenBridge_skills";
        private const string SkillsDataFile = "ScrapwardenBridge_skills_data";
        private const string SkRoot = "swk.root";
        private SkillsConfig _sk = new SkillsConfig();
        private SkillsData _skd = new SkillsData();
        private readonly HashSet<ulong> _skBoosted = new HashSet<ulong>();
        private readonly Dictionary<ulong, string> _skCraftSeen = new Dictionary<ulong, string>();
        private readonly Dictionary<ulong, string> _skUi = new Dictionary<ulong, string>();
        private bool _skDirty;

        private string KM(string key, params object[] args)
        {
            string t;
            if (_sk.msg == null || !_sk.msg.TryGetValue(key, out t) || string.IsNullOrEmpty(t)) t = key;
            for (var i = 0; i < args.Length; i++) t = t.Replace("{" + i + "}", Convert.ToString(args[i]));
            return t;
        }

        private void LoadSkills()
        {
            try { _sk = Interface.Oxide.DataFileSystem.ReadObject<SkillsConfig>(SkillsFile) ?? new SkillsConfig(); } catch { _sk = new SkillsConfig(); }
            try { _skd = Interface.Oxide.DataFileSystem.ReadObject<SkillsData>(SkillsDataFile) ?? new SkillsData(); } catch { _skd = new SkillsData(); }
            FixSkills(_sk);
            if (_skd.players == null) _skd.players = new Dictionary<ulong, SkPlayer>();
            timer.Every(1f, SkCraftTick);
            timer.Every(60f, SkMinuteTick);
            timer.Every(5f, SkRegenTick);
        }
        private static void FixSkills(SkillsConfig c)
        {
            if (c.xp == null) c.xp = new SkXpCfg();
            if (c.msg == null) c.msg = new Dictionary<string, string>();
            if (c.nodes == null || c.nodes.Count == 0) c.nodes = SkDefaultNodes();
        }
        private void SaveSkillsData() { _skDirty = false; Interface.Oxide.DataFileSystem.WriteObject(SkillsDataFile, _skd); }

        private SkPlayer SP(ulong id)
        {
            SkPlayer sp;
            if (!_skd.players.TryGetValue(id, out sp)) { sp = new SkPlayer(); _skd.players[id] = sp; }
            if (sp.ranks == null) sp.ranks = new Dictionary<string, int>();
            return sp;
        }
        private SkNode SkFind(string id) { return _sk.nodes.FirstOrDefault(n => n.id == id && n.on); }
        // Valor total de un efecto para un jugador: suma todas las mejoras (de serie o creadas en el panel) que lo dan
        private float Sk(BasePlayer p, string effect)
        {
            if (!_sk.enabled || p == null) return 0f;
            SkPlayer sp;
            if (!_skd.players.TryGetValue(p.userID, out sp) || sp.ranks.Count == 0) return 0f;
            float total = 0f; int r;
            foreach (var n in _sk.nodes) if (n.on && Eff(n) == effect && sp.ranks.TryGetValue(n.id, out r) && r > 0) total += n.per * Math.Min(r, n.max);
            return total;
        }
        private float XpFor(int level) { return _sk.baseXp * (float)Math.Pow(Math.Max(1.01f, _sk.growth), Math.Max(0, level)); }

        private void SkXp(BasePlayer p, float amount, string why)
        {
            if (!_sk.enabled || p == null || amount <= 0 || !IsRealPlayer(p)) return;
            var sp = SP(p.userID);
            if (sp.level >= _sk.maxLevel) return;
            sp.xp += amount; _skDirty = true;
            while (sp.level < _sk.maxLevel && sp.xp >= XpFor(sp.level))
            {
                sp.xp -= XpFor(sp.level); sp.level++; sp.points += Math.Max(1, _sk.pointsPerLevel);
                p.ChatMessage(KM("sk_levelup", sp.level, sp.points));
                if (sp.level % 10 == 0) Emit("skill_level", new Dictionary<string, object> { { "steamid", p.UserIDString }, { "name", p.displayName }, { "level", sp.level } });
            }
        }

        // ---- Efectos ----
        private static readonly Dictionary<string, string> SmeltTo = new Dictionary<string, string> { { "metal.ore", "metal.fragments" }, { "sulfur.ore", "sulfur" }, { "hq.metal.ore", "metal.refined" } };
        private static readonly HashSet<string> OreNames = new HashSet<string> { "stones", "metal.ore", "sulfur.ore", "hq.metal.ore" };
        private void SkGather(BasePlayer p, ResourceDispenser d, Item item)
        {
            if (!_sk.enabled || p == null || item == null) return;
            var sn = item.info.shortname; float pct = 0;
            var flesh = d != null && d.gatherType == ResourceDispenser.GatherType.Flesh;
            if (sn == "wood") pct = Sk(p, "wood");
            else if (OreNames.Contains(sn)) pct = Sk(p, "ore");
            if (flesh) pct += Sk(p, "skin");
            if (pct > 0) item.amount += Mathf.Max(0, Mathf.RoundToInt(item.amount * pct / 100f));
            var dbl = Sk(p, "double");
            if (dbl > 0 && !flesh && UnityEngine.Random.value * 100f < dbl) item.amount *= 2;
            SkXp(p, item.amount * _sk.xp.gatherPer100 / 100f, null);
            // Definitiva «Fundidor»: las menas salen ya fundidas
            string to; var smelt = Sk(p, "smelt");
            if (smelt > 0 && SmeltTo.TryGetValue(sn, out to) && UnityEngine.Random.value * 100f < smelt) { var def = ItemManager.FindItemDefinition(to); if (def != null) item.info = def; }
        }

        private void SkTakeDamage(BaseCombatEntity entity, HitInfo info)
        {
            if (!_sk.enabled || entity == null || info == null) return;
            var attacker = info.InitiatorPlayer;
            var victim = entity as BasePlayer;
            // Daño que hacen los jugadores a NPC, zombis, animales, jefes, helicóptero y Bradley
            if (attacker != null && IsRealPlayer(attacker) && entity != attacker && (victim == null || !IsRealPlayer(victim)) && entity.OwnerID == 0UL)
            {
                var dmg = Sk(attacker, "dmg");
                if (dmg > 0) info.damageTypes.ScaleAll(1f + dmg / 100f);
                // Definitiva «Vampiro»: parte del daño hecho te cura
                var ls = Sk(attacker, "lifesteal");
                if (ls > 0 && !attacker.IsDead() && !attacker.IsWounded())
                {
                    var heal = info.damageTypes.Total() * Mathf.Clamp(ls, 0, 50) / 100f;
                    if (heal > 0.1f) attacker.Heal(Mathf.Min(heal, 25f));
                }
            }
            if (victim == null || !IsRealPlayer(victim)) return;
            // Daño recibido de lo que no es un jugador
            if (attacker == null || !IsRealPlayer(attacker))
            {
                var arm = Sk(victim, "armor");
                if (arm > 0 && info.Initiator != null && !(info.Initiator is BasePlayer && IsRealPlayer((BasePlayer)info.Initiator))) info.damageTypes.ScaleAll(1f - Mathf.Clamp(arm, 0, 75) / 100f);
            }
            var rad = Sk(victim, "rad"); if (rad > 0) info.damageTypes.Scale(Rust.DamageType.Radiation, 1f - Mathf.Clamp(rad, 0, 90) / 100f);
            var fall = Sk(victim, "fall"); if (fall > 0) info.damageTypes.Scale(Rust.DamageType.Fall, 1f - Mathf.Clamp(fall, 0, 90) / 100f);
            var bleed = Sk(victim, "bleed"); if (bleed > 0) info.damageTypes.Scale(Rust.DamageType.Bleeding, 1f - Mathf.Clamp(bleed, 0, 90) / 100f);
        }

        // Fabricar más rápido: se acorta la tarea en curso de cada jugador con la mejora
        private void SkCraftTick()
        {
            if (!_sk.enabled) return;
            foreach (var p in BasePlayer.activePlayerList)
            {
                var sp = Sk(p, "speed"); var inst = Sk(p, "instant");
                if (sp <= 0 && inst <= 0) continue;
                var q = p.inventory?.crafting?.queue;
                if (q == null || q.Count == 0) continue;
                var task = q.First.Value;
                if (task.endTime <= 0) continue;
                var key = task.taskUID + ":" + task.numCrafted;
                string seen;
                if (_skCraftSeen.TryGetValue(p.userID, out seen) && seen == key) continue;
                _skCraftSeen[p.userID] = key;
                var left = task.endTime - Time.realtimeSinceStartup;
                // Definitiva «Maestro artesano»: a veces la pieza sale al instante
                if (inst > 0 && left > 0.2f && UnityEngine.Random.value * 100f < inst) { task.endTime = Time.realtimeSinceStartup + 0.1f; continue; }
                if (sp > 0 && left > 0.2f) task.endTime = Time.realtimeSinceStartup + left * (1f - Mathf.Clamp(sp, 0, 90) / 100f);
            }
        }

        private void SkCrafted(BasePlayer p, ItemCraftTask task)
        {
            SkXp(p, _sk.xp.craft, null);
            var r = Sk(p, "refund");
            if (r <= 0 || task?.blueprint?.ingredients == null || UnityEngine.Random.value * 100f >= r) return;
            var ing = task.blueprint.ingredients.Where(i => i.itemDef != null && i.amount > 0).ToList();
            if (ing.Count == 0) return;
            var pick = ing[UnityEngine.Random.Range(0, ing.Count)];
            var back = ItemManager.Create(pick.itemDef, Mathf.Max(1, Mathf.RoundToInt(pick.amount)));
            if (back != null) { p.GiveItem(back); p.ChatMessage(KM("sk_refund", pick.itemDef.displayName.english)); }
        }

        private void SkLooted(BasePlayer p, LootContainer lc)
        {
            SkXp(p, _sk.xp.crate, null);
            if (lc.inventory == null || lc.net == null) return;
            var chance = Sk(p, "scrap"); var jp = Sk(p, "jackpot");
            if ((chance <= 0 && jp <= 0) || !_skBoosted.Add(lc.net.ID.Value)) return;
            if (_skBoosted.Count > 20000) _skBoosted.Clear();
            // Definitiva «Premio gordo»: se duplica lo que hay en la caja
            if (jp > 0 && UnityEngine.Random.value * 100f < jp)
            {
                foreach (var it in lc.inventory.itemList.ToList())
                {
                    var copy = ItemManager.Create(it.info, it.amount, it.skin);
                    if (copy != null && !copy.MoveToContainer(lc.inventory)) p.GiveItem(copy);
                }
                p.ChatMessage(KM("sk_jackpot"));
            }
            if (chance <= 0 || UnityEngine.Random.value * 100f >= chance) return;
            var scrap = ItemManager.CreateByName("scrap", Math.Max(1, _sk.extraScrap));
            if (scrap != null && !scrap.MoveToContainer(lc.inventory)) scrap.Remove();
        }

        // Cada minuto: «Metabolismo» devuelve comida y agua
        private void SkMinuteTick()
        {
            if (!_sk.enabled) return;
            foreach (var p in BasePlayer.activePlayerList)
            {
                var f = Sk(p, "food");
                if (f <= 0 || p.IsDead() || p.metabolism == null) continue;
                p.metabolism.calories.Add(f); p.metabolism.hydration.Add(f);
            }
            if (_skDirty) SaveSkillsData();
        }

        // Cada 5 s: «Regeneración» cura un poco
        private void SkRegenTick()
        {
            if (!_sk.enabled) return;
            foreach (var p in BasePlayer.activePlayerList)
            {
                var r = Sk(p, "regen");
                if (r <= 0 || p.IsDead() || p.IsWounded() || p.health >= p.MaxHealth()) continue;
                p.Heal(r);
            }
        }

        // Definitiva «Segunda oportunidad»: al caer herido te levantas solo, con un tiempo de espera
        private readonly Dictionary<ulong, float> _skReviveAt = new Dictionary<ulong, float>();
        private void OnPlayerWound(BasePlayer p, HitInfo info)
        {
            if (!_sk.enabled || p == null || !IsRealPlayer(p)) return;
            var ch = Sk(p, "revive"); if (ch <= 0) return;
            var now = Time.realtimeSinceStartup; float next;
            if (_skReviveAt.TryGetValue(p.userID, out next) && now < next) { p.ChatMessage(KM("sk_revive_wait", Mathf.CeilToInt((next - now) / 60f))); return; }
            if (UnityEngine.Random.value * 100f >= ch) return;
            _skReviveAt[p.userID] = now + Math.Max(1, _sk.reviveCooldown) * 60f;
            timer.Once(4f, () =>
            {
                if (p == null || p.IsDead() || !p.IsWounded()) return;
                p.StopWounded();
                p.health = Mathf.Max(p.health, Mathf.Clamp(_sk.reviveHealth, 5f, 100f));
                p.ChatMessage(KM("sk_revived", _sk.reviveCooldown));
            });
        }

        // Al cambiar la configuración: se devuelven los puntos de mejoras borradas o con menos niveles
        private void SkRefundChanged(SkillsConfig old, SkillsConfig neu)
        {
            if (old?.nodes == null) return;
            foreach (var sp in _skd.players.Values)
            {
                if (sp.ranks == null) continue;
                foreach (var id in sp.ranks.Keys.ToList())
                {
                    var o = old.nodes.FirstOrDefault(x => x.id == id); if (o == null) continue;
                    var n = neu.nodes.FirstOrDefault(x => x.id == id);
                    var r = sp.ranks[id]; var keep = n == null ? 0 : Math.Min(r, n.max);
                    if (keep == r) continue;
                    sp.points += (r - keep) * Math.Max(1, o.cost); _skDirty = true;
                    if (keep == 0) sp.ranks.Remove(id); else sp.ranks[id] = keep;
                }
            }
        }

        // ---- Acciones ----
        private int TreeSpent(SkPlayer sp, string tree)
        {
            var sum = 0;
            foreach (var kv in sp.ranks) { var n = _sk.nodes.FirstOrDefault(x => x.id == kv.Key); if (n != null && n.tree == tree) sum += kv.Value * Math.Max(1, n.cost); }
            return sum;
        }
        private bool Unlocked(SkPlayer sp, SkNode n) { return TreeSpent(sp, n.tree) >= (n.tier - 1) * Math.Max(1, _sk.tierPoints); }

        private void SkUpgrade(BasePlayer p, string id)
        {
            var n = SkFind(id); if (n == null) return;
            var sp = SP(p.userID); int r; sp.ranks.TryGetValue(id, out r);
            if (r >= n.max) return;
            if (!Unlocked(sp, n)) { p.ChatMessage(KM("sk_locked", (n.tier - 1) * _sk.tierPoints)); return; }
            if (sp.points < n.cost) { p.ChatMessage(KM("sk_no_points")); return; }
            sp.points -= n.cost; sp.ranks[id] = r + 1; _skDirty = true;
        }

        private void SkReset(BasePlayer p)
        {
            var sp = SP(p.userID);
            var spent = sp.ranks.Sum(kv => { var n = _sk.nodes.FirstOrDefault(x => x.id == kv.Key); return kv.Value * (n != null ? Math.Max(1, n.cost) : 1); });
            if (spent == 0) return;
            if (_sk.resetCost > 0)
            {
                var have = p.inventory.GetAmount(ItemManager.FindItemDefinition("scrap").itemid);
                if (have < _sk.resetCost) { p.ChatMessage(KM("sk_reset_cost", _sk.resetCost)); return; }
                p.inventory.Take(null, ItemManager.FindItemDefinition("scrap").itemid, _sk.resetCost);
            }
            sp.ranks.Clear(); sp.points += spent; _skDirty = true;
            p.ChatMessage(KM("sk_reset_done", spent));
        }

        // ---- Ventana ----
        private void SkDraw(BasePlayer p)
        {
            string tree; if (!_skUi.TryGetValue(p.userID, out tree)) return;
            var sp = SP(p.userID);
            CuiHelper.DestroyUi(p, SkRoot);
            var c = new CuiElementContainer();
            c.Add(new CuiPanel { Image = { Color = "0 0 0 0.55" }, RectTransform = { AnchorMin = "0 0", AnchorMax = "1 1" }, CursorEnabled = true }, "Overlay", SkRoot);
            UiBox(c, SkRoot, "swk.win", CBg, 0.18f, 0.12f, 0.82f, 0.88f);
            UiText(c, "swk.win", KM("ui_title"), 20, CText, TextAnchor.MiddleLeft, 0.03f, 0.91f, 0.4f, 0.98f);
            var need = sp.level >= _sk.maxLevel ? 0 : XpFor(sp.level);
            UiText(c, "swk.win", KM("ui_level", sp.level, need > 0 ? Mathf.FloorToInt(sp.xp) + " / " + Mathf.CeilToInt(need) : "MAX", sp.points), 13, "0.88 0.66 0.23 1", TextAnchor.MiddleRight, 0.35f, 0.91f, 0.88f, 0.98f);
            UiBtn(c, "swk.win", "✕", "swk.ui close", COxide, 0.92f, 0.925f, 0.975f, 0.975f, 14);
            // Barra de experiencia
            UiBox(c, "swk.win", "swk.bar", CRow, 0.03f, 0.885f, 0.97f, 0.9f);
            if (need > 0) UiBox(c, "swk.bar", "swk.barfill", CPatina, 0f, 0f, Mathf.Clamp01(sp.xp / need), 1f);
            for (var i = 0; i < SkTrees.Length; i++)
            {
                var t = SkTrees[i];
                UiBtn(c, "swk.win", "      " + KM("tree_" + t) + " (" + TreeSpent(sp, t) + ")", "swk.ui tree " + t, t == tree ? CPatina : CSteel, 0.03f + i * 0.19f, 0.81f, 0.2f + i * 0.19f, 0.865f, 12);
                string ti; if (SkTreeIcons.TryGetValue(t, out ti)) UiIcon(c, "swk.win", ti, 0.036f + i * 0.19f, 0.815f, 0.062f + i * 0.19f, 0.86f);
            }
            var nodes = _sk.nodes.Where(n => n.tree == tree && n.on).OrderBy(n => n.tier).ToList();
            var rows = Math.Min(nodes.Count, 8); float step = rows > 6 ? 0.68f / rows : 0.115f;
            for (var i = 0; i < rows; i++)
            {
                var n = nodes[i]; int r; sp.ranks.TryGetValue(n.id, out r);
                var unlocked = Unlocked(sp, n);
                float y1 = 0.78f - i * step, y0 = y1 - step * 0.87f;
                UiBox(c, "swk.win", "swk.n" + i, unlocked ? CRow : "0.11 0.12 0.14 1", 0.03f, y0, 0.97f, y1);
                UiBox(c, "swk.n" + i, "swk.ni" + i, r > 0 ? "0.22 0.33 0.32 1" : CPanel, 0.008f, 0.1f, 0.068f, 0.9f);
                UiIcon(c, "swk.ni" + i, SkIcon(n), 0.08f, 0.08f, 0.92f, 0.92f, unlocked ? "1 1 1 1" : "1 1 1 0.35");
                UiText(c, "swk.n" + i, "<b>" + SkName(n) + "</b>  <size=11><color=#9aa4ad>" + KM("ui_tier", n.tier) + "</color>" + (n.tier >= 3 ? "  <color=#e0a83a>★ " + KM("ui_ultimate") + "</color>" : "") + "</size>", 14, unlocked ? CText : CMuted, TextAnchor.UpperLeft, 0.085f, 0.45f, 0.66f, 0.95f);
                UiText(c, "swk.n" + i, SkDesc(n, r), 11, CMuted, TextAnchor.LowerLeft, 0.085f, 0.06f, 0.7f, 0.5f);
                UiText(c, "swk.n" + i, r + " / " + n.max, 13, "0.88 0.66 0.23 1", TextAnchor.MiddleCenter, 0.68f, 0f, 0.79f, 1f);
                if (r < n.max) UiBtn(c, "swk.n" + i, unlocked ? KM("ui_upgrade", n.cost) : KM("ui_locked"), "swk.ui up " + n.id, unlocked && sp.points >= n.cost ? CPatina : CSteel, 0.8f, 0.18f, 0.98f, 0.82f);
            }
            UiBtn(c, "swk.win", KM("ui_reset", _sk.resetCost), "swk.ui reset", COxide, 0.03f, 0.03f, 0.26f, 0.08f, 11);
            UiText(c, "swk.win", KM("ui_hint", _sk.tierPoints), 11, CMuted, TextAnchor.MiddleRight, 0.3f, 0.03f, 0.97f, 0.08f);
            CuiHelper.AddUi(p, c);
        }

        [ConsoleCommand("swk.ui")]
        private void CmdSkillsUi(ConsoleSystem.Arg arg)
        {
            var p = arg.Player(); if (p == null || !_sk.enabled) return;
            string tree; if (!_skUi.TryGetValue(p.userID, out tree)) tree = "gather";
            var a = arg.GetString(0); var v = arg.GetString(1);
            if (a == "close") { CuiHelper.DestroyUi(p, SkRoot); _skUi.Remove(p.userID); return; }
            if (a == "tree" && SkTrees.Contains(v)) tree = v;
            else if (a == "up") SkUpgrade(p, v);
            else if (a == "reset") SkReset(p);
            _skUi[p.userID] = tree;
            SkDraw(p);
        }

        [ChatCommand("skills")]
        private void ChatSkills(BasePlayer player, string command, string[] args)
        {
            if (!_sk.enabled) { player.ChatMessage(M("off")); return; }
            _skUi[player.userID] = "gather";
            SkDraw(player);
        }

        private void UnloadSkills()
        {
            foreach (var p in BasePlayer.activePlayerList) CuiHelper.DestroyUi(p, SkRoot);
            if (_skDirty) SaveSkillsData();
        }

        // scrapwarden.skills <json base64> | stats | xp <steamid> <n> | resetplayer <steamid>
        [ConsoleCommand("scrapwarden.skills")]
        private void CmdSkills(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            var a = arg.GetString(0);
            if (a == "xp" || a == "resetplayer")
            {
                ulong id;
                if (!ulong.TryParse(arg.GetString(1), out id)) { arg.ReplyWith(Reply(new { error = "bad_id" })); return; }
                var sp = SP(id);
                if (a == "resetplayer") { _skd.players.Remove(id); _skDirty = true; arg.ReplyWith(Reply(new { ok = true })); return; }
                var bp = BasePlayer.FindByID(id);
                var n = (float)arg.GetFloat(2);
                if (bp != null) SkXp(bp, n, null); else { sp.xp += n; _skDirty = true; }
                arg.ReplyWith(Reply(new { ok = true, level = sp.level }));
                return;
            }
            if (!string.IsNullOrEmpty(a) && a != "stats")
            {
                SkillsConfig c;
                try { c = JsonConvert.DeserializeObject<SkillsConfig>(FromB64(a)); } catch { c = null; }
                if (c == null) { arg.ReplyWith(Reply(new { error = "bad_skills" })); return; }
                FixSkills(c);
                SkRefundChanged(_sk, c);
                _sk = c;
                Interface.Oxide.DataFileSystem.WriteObject(SkillsFile, _sk);
            }
            var top = _skd.players.OrderByDescending(kv => kv.Value.level).ThenByDescending(kv => kv.Value.xp).Take(10)
                .Select(kv => new { steamid = kv.Key.ToString(), level = kv.Value.level, points = kv.Value.points, spent = kv.Value.ranks.Values.Sum() }).ToList();
            arg.ReplyWith(Reply(new { ok = true, players = _skd.players.Count, top }));
        }

        #endregion


        #region Gun Game
        // Minijuego de servidor entero: todos empiezan con la primera arma de la lista y cada baja sube a la
        // siguiente; gana quien mata con la última. Arena alrededor de un monumento o de un punto fijado con /gungame aqui.
        private class GgWeapon { public string s; }
        private class GgConfig
        {
            public bool enabled = false;
            public string arena = "monument";      // monument | point
            public string monument = "";
            public float x, z;
            public float radius = 80f;
            public List<GgWeapon> weapons = new List<GgWeapon>();
            public List<KitItem> attire = new List<KitItem>();
            public List<KitItem> reward = new List<KitItem>();
            public bool meleeDemote = true;        // morir a cuchillo/melee te baja un nivel
            public int mags = 3;                   // cargadores de munición extra
            public Dictionary<string, string> msg = new Dictionary<string, string>();
        }
        private class GgData { public Dictionary<ulong, int> wins = new Dictionary<ulong, int>(); public int rounds; }
        private const string GgFile = "ScrapwardenBridge_gungame", GgDataFile = "ScrapwardenBridge_gungame_data", GgHud = "swgg.hud";
        private GgConfig _gg = new GgConfig();
        private GgData _ggd = new GgData();
        private readonly Dictionary<ulong, int> _ggLevel = new Dictionary<ulong, int>();
        private readonly Dictionary<ulong, int> _ggKills = new Dictionary<ulong, int>();
        private Vector3 _ggCenter; private bool _ggHasCenter; private string _ggWhere = "";
        private static readonly string[] GgDefault = { "bow.hunting", "crossbow", "pistol.nailgun", "pistol.revolver", "pistol.semiauto", "pistol.python", "pistol.m92",
            "shotgun.waterpipe", "shotgun.double", "shotgun.pump", "smg.2", "smg.thompson", "smg.mp5", "rifle.semiauto", "rifle.m39", "rifle.lr300", "rifle.ak", "rifle.bolt", "lmg.m249", "knife.combat" };
        private string GM(string key, params object[] args)
        {
            string t;
            if (_gg.msg == null || !_gg.msg.TryGetValue(key, out t) || string.IsNullOrEmpty(t)) t = key;
            try { return args.Length > 0 ? string.Format(t, args) : t; } catch { return t; }
        }
        private bool GgOn() { return _gg.enabled && _gg.weapons.Count > 0 && _ggHasCenter; }

        private void LoadGunGame()
        {
            try { _gg = Interface.Oxide.DataFileSystem.ReadObject<GgConfig>(GgFile) ?? new GgConfig(); } catch { _gg = new GgConfig(); }
            try { _ggd = Interface.Oxide.DataFileSystem.ReadObject<GgData>(GgDataFile) ?? new GgData(); } catch { _ggd = new GgData(); }
            FixGg(_gg);
            if (_ggd.wins == null) _ggd.wins = new Dictionary<ulong, int>();
            GgResolveCenter();
            timer.Every(2f, GgTick);
            if (GgOn()) foreach (var p in BasePlayer.activePlayerList) GgEquip(p, true);
        }
        private static void FixGg(GgConfig c)
        {
            if (c.weapons == null || c.weapons.Count == 0) c.weapons = GgDefault.Select(w => new GgWeapon { s = w }).ToList();
            c.weapons = c.weapons.Where(w => w != null && ItemManager.FindItemDefinition(w.s ?? "") != null).ToList();
            if (c.attire == null) c.attire = new List<KitItem>();
            if (c.reward == null) c.reward = new List<KitItem>();
            if (c.msg == null) c.msg = new Dictionary<string, string>();
            c.radius = Mathf.Clamp(c.radius, 30f, 400f);
            c.mags = Mathf.Clamp(c.mags, 1, 10);
        }
        private void GgResolveCenter()
        {
            _ggHasCenter = false; _ggWhere = "";
            if (_gg.arena == "point") { if (_gg.x != 0 || _gg.z != 0) { _ggCenter = new Vector3(_gg.x, 0, _gg.z); _ggHasCenter = true; _ggWhere = Grid(_ggCenter); } return; }
            if (TerrainMeta.Path == null) return;
            var m = TerrainMeta.Path.Monuments.FirstOrDefault(x => x != null && x.displayPhrase != null && string.Equals(x.displayPhrase.english, _gg.monument, StringComparison.OrdinalIgnoreCase));
            if (m == null) return;
            _ggCenter = m.transform.position; _ggHasCenter = true; _ggWhere = m.displayPhrase.english + " (" + Grid(_ggCenter) + ")";
        }
        private void SaveGgData() { Interface.Oxide.DataFileSystem.WriteObject(GgDataFile, _ggd); }

        // Punto libre dentro de la arena, lejos de los demás si se puede
        private Vector3 GgSpawnPoint()
        {
            Vector3 best = _ggCenter; float bestScore = -1f;
            for (var i = 0; i < 14; i++)
            {
                var off = UnityEngine.Random.insideUnitCircle * (_gg.radius * 0.85f);
                var at = _ggCenter + new Vector3(off.x, 0, off.y); Vector3 p;
                if (!OnNavMesh(at, 10f, out p) && !OnGround(at, out p)) continue;
                var near = BasePlayer.activePlayerList.Where(o => o != null && !o.IsDead()).Select(o => Vector3.Distance(o.transform.position, p)).DefaultIfEmpty(999f).Min();
                if (near > bestScore) { bestScore = near; best = p; }
                if (near > 25f) break;
            }
            if (bestScore < 0) { Vector3 g; if (OnGround(_ggCenter, out g)) best = g; else best = new Vector3(_ggCenter.x, Mathf.Max(TerrainMeta.HeightMap.GetHeight(_ggCenter), 0f) + 1f, _ggCenter.z); }
            return best;
        }

        // Quita todo y da ropa + el arma de su nivel (con munición); opcionalmente lo lleva a la arena
        private void GgEquip(BasePlayer p, bool teleport)
        {
            if (!GgOn() || p == null || !IsRealPlayer(p) || p.IsDead()) return;
            int lv; if (!_ggLevel.TryGetValue(p.userID, out lv)) { lv = 0; _ggLevel[p.userID] = 0; }
            lv = Mathf.Clamp(lv, 0, _gg.weapons.Count - 1);
            p.inventory.Strip();
            foreach (var a in _gg.attire) { var it = ItemManager.CreateByName(a.s, Math.Max(1, a.a), a.skin); if (it != null && !it.MoveToContainer(p.inventory.containerWear)) it.MoveToContainer(p.inventory.containerMain); }
            var w = ItemManager.CreateByName(_gg.weapons[lv].s, 1);
            if (w != null)
            {
                var proj = w.GetHeldEntity() as BaseProjectile;
                if (proj != null && proj.primaryMagazine != null) proj.primaryMagazine.contents = proj.primaryMagazine.capacity;
                w.MoveToContainer(p.inventory.containerBelt, 0);
                if (proj != null && proj.primaryMagazine != null && proj.primaryMagazine.ammoType != null)
                {
                    var ammo = ItemManager.Create(proj.primaryMagazine.ammoType, Math.Max(10, proj.primaryMagazine.capacity) * _gg.mags);
                    if (ammo != null) ammo.MoveToContainer(p.inventory.containerMain);
                }
            }
            var med = ItemManager.CreateByName("bandage", 3); if (med != null) med.MoveToContainer(p.inventory.containerBelt, 1);
            p.metabolism.calories.value = p.metabolism.calories.max; p.metabolism.hydration.value = p.metabolism.hydration.max; p.metabolism.isDirty = true;
            if (teleport) { p.Teleport(GgSpawnPoint()); p.Heal(p.MaxHealth()); }
            GgHudDraw(p);
        }

        private void GgHudDraw(BasePlayer p)
        {
            CuiHelper.DestroyUi(p, GgHud);
            if (!GgOn() || p == null) return;
            int lv; _ggLevel.TryGetValue(p.userID, out lv);
            var def = ItemManager.FindItemDefinition(_gg.weapons[Mathf.Clamp(lv, 0, _gg.weapons.Count - 1)].s);
            var c = new CuiElementContainer();
            c.Add(new CuiPanel { Image = { Color = "0.07 0.09 0.11 0.82" }, RectTransform = { AnchorMin = "0.79 0.80", AnchorMax = "0.995 0.905" } }, "Hud", GgHud);
            UiBox(c, GgHud, GgHud + ".ic", CPanel, 0.03f, 0.1f, 0.27f, 0.9f);
            if (def != null) UiIcon(c, GgHud + ".ic", def.shortname, 0.08f, 0.08f, 0.92f, 0.92f);
            UiText(c, GgHud, "<b>" + GM("hud_level", lv + 1, _gg.weapons.Count) + "</b>", 13, CText, TextAnchor.UpperLeft, 0.31f, 0.52f, 0.98f, 0.92f);
            UiText(c, GgHud, def != null ? def.displayName.english : "", 11, CMuted, TextAnchor.MiddleLeft, 0.31f, 0.3f, 0.98f, 0.55f);
            var leader = _ggLevel.Where(kv => BasePlayer.FindByID(kv.Key) != null).OrderByDescending(kv => kv.Value).FirstOrDefault();
            var ln = leader.Key != 0 ? BasePlayer.FindByID(leader.Key)?.displayName : null;
            if (ln != null) UiText(c, GgHud, GM("hud_leader", ln, leader.Value + 1), 10, CAmber, TextAnchor.LowerLeft, 0.31f, 0.06f, 0.98f, 0.32f);
            CuiHelper.AddUi(p, c);
        }
        private void GgHudAll() { foreach (var p in BasePlayer.activePlayerList) GgHudDraw(p); }

        // Baja: el que mata sube; con la última arma gana la ronda. Morir a melee baja un nivel.
        private void GgOnDeath(BasePlayer victim, HitInfo info)
        {
            if (!GgOn() || victim == null || !IsRealPlayer(victim)) return;
            victim.inventory.Strip();   // no deja nada en el suelo
            var killer = info?.InitiatorPlayer;
            if (killer != null && killer != victim && IsRealPlayer(killer))
            {
                int lv; _ggLevel.TryGetValue(killer.userID, out lv);
                int k; _ggKills.TryGetValue(killer.userID, out k); _ggKills[killer.userID] = k + 1;
                if (lv >= _gg.weapons.Count - 1) { GgWin(killer); return; }
                _ggLevel[killer.userID] = lv + 1;
                var melee = info.Weapon is BaseMelee;
                if (melee && _gg.meleeDemote) { int vl; _ggLevel.TryGetValue(victim.userID, out vl); if (vl > 0) { _ggLevel[victim.userID] = vl - 1; victim.ChatMessage(GM("demoted")); } }
                NextTick(() => { if (killer != null && !killer.IsDead()) { GgEquip(killer, false); killer.Heal(25f); } });
                if (lv + 1 == _gg.weapons.Count - 1) PrintToChat(GM("last_weapon", killer.displayName));
                GgHudAll();
            }
            // Reaparición rápida
            timer.Once(3f, () => { if (victim != null && victim.IsConnected && victim.IsDead()) victim.Respawn(); });
        }
        private void GgWin(BasePlayer w)
        {
            int n; _ggd.wins.TryGetValue(w.userID, out n); _ggd.wins[w.userID] = n + 1; _ggd.rounds++; SaveGgData();
            PrintToChat(GM("winner", w.displayName, n + 1));
            Emit("pve_event", new Dictionary<string, object> { { "kind", "gungame_win" }, { "name", w.displayName }, { "steamid", w.UserIDString }, { "wins", n + 1 } });
            _ggLevel.Clear(); _ggKills.Clear();
            NextTick(() =>
            {
                foreach (var p in BasePlayer.activePlayerList) if (!p.IsDead()) GgEquip(p, true);
                if (w != null && _gg.reward.Count > 0) foreach (var r in _gg.reward) { var it = ItemManager.CreateByName(r.s, Math.Max(1, r.a), r.skin); if (it != null) w.GiveItem(it); }
            });
        }

        // Cada 2 s: quien sale de la arena vuelve dentro
        private void GgTick()
        {
            if (!GgOn()) return;
            foreach (var p in BasePlayer.activePlayerList.ToList())
            {
                if (p == null || p.IsDead() || p.IsSleeping() || !IsRealPlayer(p) || p.IsAdmin && p.IsFlying) continue;
                var d = p.transform.position; d.y = 0; var c = _ggCenter; c.y = 0;
                if (Vector3.Distance(d, c) > _gg.radius) { p.Teleport(GgSpawnPoint()); p.ChatMessage(GM("out")); }
            }
        }
        private void GgRespawned(BasePlayer p) { if (GgOn()) NextTick(() => GgEquip(p, true)); }
        private void GgConnected(BasePlayer p)
        {
            if (!GgOn()) return;
            if (!_ggLevel.ContainsKey(p.userID)) _ggLevel[p.userID] = 0;
            timer.Once(2f, () => { if (p != null && p.IsConnected) { if (p.IsSleeping()) p.EndSleeping(); GgEquip(p, true); p.ChatMessage(GM("welcome", _gg.weapons.Count)); } });
        }
        // Nada de construir, tirar objetos ni saquear cuerpos
        private object CanBuild(Planner planner, Construction prefab, Construction.Target target) { return GgOn() && planner?.GetOwnerPlayer() != null && !planner.GetOwnerPlayer().IsAdmin ? (object)false : null; }
        private object CanDropActiveItem(BasePlayer p) { return GgOn() ? (object)false : null; }
        private void OnEntitySpawned(BaseNetworkable e)
        {
            if (!GgOn() || e == null || !(e is PlayerCorpse || e is DroppedItemContainer)) return;
            var be = e as BaseEntity;
            NextTick(() => { if (be != null && !be.IsDestroyed) be.Kill(); });
        }

        [ChatCommand("gungame")]
        private void ChatGunGame(BasePlayer p, string command, string[] args)
        {
            if (args.Length > 0 && (args[0] == "aqui" || args[0] == "here"))
            {
                if (!CanAdmin(p)) { p.ChatMessage(T("noperm")); return; }
                _gg.arena = "point"; _gg.x = p.transform.position.x; _gg.z = p.transform.position.z;
                Interface.Oxide.DataFileSystem.WriteObject(GgFile, _gg); GgResolveCenter();
                p.ChatMessage(GM("center_set", Grid(p.transform.position), (int)_gg.radius));
                Emit("pve_event", new Dictionary<string, object> { { "kind", "gungame_center" }, { "x", Math.Round(_gg.x) }, { "z", Math.Round(_gg.z) } });
                return;
            }
            if (!GgOn()) { p.ChatMessage(GM("off")); return; }
            var lines = _gg.weapons.Select((w, i) => { var d = ItemManager.FindItemDefinition(w.s); return (i + 1) + ". " + (d != null ? d.displayName.english : w.s); });
            p.ChatMessage(GM("ladder") + "\n" + string.Join("\n", lines.ToArray()));
        }

        [ConsoleCommand("scrapwarden.gungame")]
        private void CmdGunGame(ConsoleSystem.Arg arg)
        {
            if (arg.Connection != null) return;
            if (arg.HasArgs(1))
            {
                var a = arg.GetString(0);
                if (a == "reset") { _ggLevel.Clear(); _ggKills.Clear(); foreach (var p in BasePlayer.activePlayerList) GgEquip(p, true); }
                else if (a == "resetwins") { _ggd = new GgData(); SaveGgData(); }
                else if (a != "status")
                {
                    GgConfig c;
                    try { c = JsonConvert.DeserializeObject<GgConfig>(FromB64(a)); } catch { c = null; }
                    if (c == null) { arg.ReplyWith(Reply(new { error = "bad_gungame" })); return; }
                    var was = GgOn();
                    FixGg(c); _gg = c;
                    Interface.Oxide.DataFileSystem.WriteObject(GgFile, _gg);
                    GgResolveCenter();
                    if (GgOn()) foreach (var p in BasePlayer.activePlayerList) GgEquip(p, !was);
                    else if (was) foreach (var p in BasePlayer.activePlayerList) CuiHelper.DestroyUi(p, GgHud);
                }
            }
            var players = BasePlayer.activePlayerList.Where(IsRealPlayer).Select(p => { int lv; _ggLevel.TryGetValue(p.userID, out lv); int k; _ggKills.TryGetValue(p.userID, out k); return (object)new { steamid = p.UserIDString, name = p.displayName, level = lv + 1, kills = k }; }).ToList();
            var top = _ggd.wins.OrderByDescending(kv => kv.Value).Take(10).Select(kv => (object)new { steamid = kv.Key.ToString(), name = covalence.Players.FindPlayerById(kv.Key.ToString())?.Name ?? kv.Key.ToString(), wins = kv.Value }).ToList();
            arg.ReplyWith(Reply(new { ok = true, on = GgOn(), enabled = _gg.enabled, hasCenter = _ggHasCenter, where = _ggWhere, weapons = _gg.weapons.Count, players, top, rounds = _ggd.rounds,
                unknown = _gg.attire.Concat(_gg.reward).Where(it => ItemManager.FindItemDefinition(it.s) == null).Select(it => it.s).ToList() }));
        }
        #endregion

    }
}
