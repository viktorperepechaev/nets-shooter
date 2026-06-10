#include "App.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <string>
#include <unordered_map>
#include <vector>

struct PerSocketData {
  uint32_t id;
};

struct Player {
  double x;
  double y;
  double cooldown = 0;
  double hp = 0;
  uint32_t last_seq = 0;
  std::string name;
};

struct Shot {
  uint32_t id;
  double x, y, vx, vy;
  uint32_t owner;
  double ttl;
  uint32_t cid = 0;
};

static constexpr double ARENA_W = 900.0;
static constexpr double ARENA_H = 600.0;
static constexpr double SPEED = 240.0;
static constexpr double RADIUS = 18.0;
static constexpr double DT = 0.016;
static constexpr int TICK_MS = 16;
static constexpr int PORT = 9001;

static constexpr double SHOT_SPEED = 480.0;
static constexpr double SHOT_RADIUS = 6.0;
static constexpr double SHOT_TTL = 2.0;
static constexpr double SHOT_COOLDOWN = 0.25;

static constexpr double MAX_HEALTH = 100.0;
static constexpr double SHOT_DAMAGE = 20.0;

static constexpr double MAX_INPUT_DT = 0.1;

struct World {
  uWS::App *app;
  std::unordered_map<uint32_t, Player> players;
  std::vector<Shot> shots;
  uint32_t next_shot_id = 1;
};

static void respawn(Player &p) {
  p.x = RADIUS + (std::rand() % (int)(ARENA_W - 2 * RADIUS));
  p.y = RADIUS + (std::rand() % (int)(ARENA_H - 2 * RADIUS));
  p.hp = MAX_HEALTH;
  p.cooldown = 0;
}

static std::string f2(double v) {
  char buf[32];
  std::snprintf(buf, sizeof buf, "%.2f", v);
  return buf;
}

static std::string json_escape(const std::string &s) {
  std::string o;
  o.reserve(s.size() + 2);
  for (char c : s) {
    switch (c) {
    case '"':
      o += "\\\"";
      break;
    case '\\':
      o += "\\\\";
      break;
    case '\n':
      o += "\\n";
      break;
    case '\r':
      o += "\\r";
      break;
    case '\t':
      o += "\\t";
      break;
    default:
      if ((unsigned char)c >= 0x20)
        o += c; // управляющие символы выбрасываем
    }
  }
  return o;
}

static std::string build_snapshot(const World &w) {
  std::string s = "{\"players\":[";
  bool first = true;
  for (const auto &kv : w.players) {
    if (!first)
      s += ',';
    first = false;
    s += "{\"id\":" + std::to_string(kv.first) + ",\"x\":" + f2(kv.second.x) +
         ",\"y\":" + f2(kv.second.y) +
         ",\"hp\":" + std::to_string((int)(kv.second.hp + 0.5)) +
         ",\"seq\":" + std::to_string(kv.second.last_seq) +
         ",\"name\":\"" + json_escape(kv.second.name) + "\"}";
  }
  s += "],\"shots\":[";
  first = true;
  for (const auto &sh : w.shots) {
    if (!first)
      s += ',';
    first = false;
    s += "{\"id\":" + std::to_string(sh.id) +
         ",\"x\":" + std::to_string((int)(sh.x + 0.5)) +
         ",\"y\":" + std::to_string((int)(sh.y + 0.5)) +
         ",\"owner\":" + std::to_string(sh.owner) +
         ",\"cid\":" + std::to_string(sh.cid) + "}";
  }
  s += "]}";
  return s;
}

static void tick(World &w) {
  for (auto &kv : w.players) {
    Player &p = kv.second;
    if (p.cooldown > 0) {
      p.cooldown -= DT;
      if (p.cooldown < 0)
        p.cooldown = 0;
    }
  }

  for (auto &sh : w.shots) {
    sh.x += sh.vx * DT;
    sh.y += sh.vy * DT;
    sh.ttl -= DT;
  }

  for (auto &sh : w.shots) {
    for (auto &kv : w.players) {
      Player &p = kv.second;
      if (sh.owner == kv.first)
        continue;
      double dx = p.x - sh.x;
      double dy = p.y - sh.y;
      double dist = std::sqrt(dx * dx + dy * dy);
      if (dist < RADIUS + SHOT_RADIUS) {
        p.hp -= SHOT_DAMAGE;
        sh.ttl = -1;
        if (p.hp <= 0)
          respawn(p);
        break;
      }
    }
  }

  w.shots.erase(std::remove_if(w.shots.begin(), w.shots.end(),
                               [](const Shot &sh) {
                                 return sh.ttl <= 0 || sh.x < 0 ||
                                        sh.x > ARENA_W || sh.y < 0 ||
                                        sh.y > ARENA_H;
                               }),
                w.shots.end());

  std::string snap = build_snapshot(w);
  w.app->publish("game", snap, uWS::OpCode::TEXT);
}

int main() {
  std::srand((unsigned)std::time(nullptr));

  World world;
  uWS::App app;
  world.app = &app;
  uint32_t next_id = 1;

  app.ws<PerSocketData>(
      "/*",
      {.open =
           [&world, &next_id](auto *ws) {
             uint32_t id = next_id++;
             ws->getUserData()->id = id;
             Player p{};
             respawn(p);
             world.players[id] = p;
             ws->subscribe("game");
             std::string welcome =
                 "{\"type\":\"welcome\",\"you\":" + std::to_string(id) +
                 ",\"w\":" + std::to_string((int)ARENA_W) +
                 ",\"h\":" + std::to_string((int)ARENA_H) +
                 ",\"maxHp\":" + std::to_string((int)MAX_HEALTH) + "}";
             ws->send(welcome, uWS::OpCode::TEXT);
             printf("игрок %u подключился (всего %zu)\n", id,
                    world.players.size());
           },
       .message =
           [&world](auto *ws, std::string_view msg, uWS::OpCode) {
             uint32_t id = ws->getUserData()->id;
             auto it = world.players.find(id);
             if (it == world.players.end())
               return;

             if (!msg.empty() && msg[0] == 'n') {
               std::string_view nv = msg;
               nv.remove_prefix(1);
               while (!nv.empty() && nv.front() == ' ')
                 nv.remove_prefix(1);
               std::string name(nv);
               if (name.size() > 16)
                 name.resize(16);
               it->second.name = name;
               return;
             }

             if (!msg.empty() && msg[0] == 's') {
               Player &p = it->second;
               if (p.cooldown > 0)
                 return;
               double tx = 0, ty = 0, ox = 0, oy = 0;
               unsigned long cid = 0;
               int n = std::sscanf(std::string(msg).c_str(),
                                   "s %lf %lf %lf %lf %lu", &tx, &ty, &ox, &oy,
                                   &cid);
               if (n < 2)
                 return;

               double sx = p.x, sy = p.y;
               if (n >= 4) {
                 sx = std::max(RADIUS, std::min(ARENA_W - RADIUS, ox));
                 sy = std::max(RADIUS, std::min(ARENA_H - RADIUS, oy));
               }
               double dx = tx - sx;
               double dy = ty - sy;
               double len = std::sqrt(dx * dx + dy * dy);
               if (len == 0)
                 return;
               dx /= len;
               dy /= len;
               world.shots.push_back(Shot{world.next_shot_id++, sx, sy,
                                          dx * SHOT_SPEED, dy * SHOT_SPEED, id,
                                          SHOT_TTL,
                                          (n >= 5) ? (uint32_t)cid : 0u});
               p.cooldown = SHOT_COOLDOWN;
               return;
             }

             if (!msg.empty() && msg[0] == 'i') {
               unsigned long seq = 0;
               int mask = 0;
               double dt_ms = 0;
               if (std::sscanf(std::string(msg).c_str(), "i %lu %d %lf", &seq,
                               &mask, &dt_ms) != 3)
                 return;
               if (mask < 0)
                 mask = 0;
               if (mask > 15)
                 mask = 15;
               double dt = dt_ms / 1000.0;
               if (dt < 0)
                 dt = 0;
               if (dt > MAX_INPUT_DT)
                 dt = MAX_INPUT_DT;

               Player &p = it->second;
               double vx = ((mask & 8) ? 1.0 : 0.0) - ((mask & 2) ? 1.0 : 0.0);
               double vy = ((mask & 4) ? 1.0 : 0.0) - ((mask & 1) ? 1.0 : 0.0);
               p.x += vx * SPEED * dt;
               p.y += vy * SPEED * dt;
               if (p.x < RADIUS)
                 p.x = RADIUS;
               if (p.x > ARENA_W - RADIUS)
                 p.x = ARENA_W - RADIUS;
               if (p.y < RADIUS)
                 p.y = RADIUS;
               if (p.y > ARENA_H - RADIUS)
                 p.y = ARENA_H - RADIUS;
               if (seq > p.last_seq)
                 p.last_seq = (uint32_t)seq;
             }
           },
       .close =
           [&world](auto *ws, int, std::string_view) {
             uint32_t id = ws->getUserData()->id;
             world.players.erase(id);
             printf("игрок %u отключился (всего %zu)\n", id,
                    world.players.size());
           }});

  struct us_loop_t *loop = (struct us_loop_t *)uWS::Loop::get();
  struct us_timer_t *timer = us_create_timer(loop, 0, sizeof(World *));
  *(World **)us_timer_ext(timer) = &world;
  us_timer_set(
      timer,
      [](struct us_timer_t *t) {
        World *w = *(World **)us_timer_ext(t);
        tick(*w);
      },
      TICK_MS, TICK_MS);

  app.listen(PORT, [](auto *token) {
    if (token)
      printf("game server listening on :%d\n", PORT);
    else
      printf("FAILED to listen on :%d\n", PORT);
  });
  app.run();
  return 0;
}
