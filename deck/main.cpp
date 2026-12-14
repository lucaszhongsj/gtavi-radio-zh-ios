// recognize — Steam Deck 字幕识别 CLI（阶段 0 验证用）
//
// 用法：
//   parec --format=float32le --rate=48000 --channels=2 --latency-msec=20 \
//     | ./recognize --packs /path/to/packs
//
// 输出：每行一条 JSON（recognized 事件），便于后续 overlay 消费。
#include "gamesub_c_api.h"

#include <sqlite3.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

namespace {

std::atomic<bool> g_stop{false};
void on_signal(int) { g_stop = true; }

double now_sec() {
    using namespace std::chrono;
    return duration<double>(steady_clock::now().time_since_epoch()).count();
}

std::string json_escape(const std::string &in) {
    std::string out;
    out.reserve(in.size() + 8);
    for (unsigned char c : in) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    return out;
}

// 一个库的字幕查询器
struct SubStore {
    sqlite3 *db = nullptr;
    sqlite3_stmt *cue = nullptr;

    bool open(const std::string &path) {
        if (sqlite3_open_v2(path.c_str(), &db, SQLITE_OPEN_READONLY, nullptr) != SQLITE_OK) {
            return false;
        }
        const char *sql =
            "SELECT a, b, zh, src, speaker FROM cue WHERE n=? AND a<=? AND b>=? "
            "ORDER BY a LIMIT 1";
        if (sqlite3_prepare_v2(db, sql, -1, &cue, nullptr) != SQLITE_OK) return false;
        return true;
    }

    // 返回命中字幕（zh 优先，其次 src）
    std::string cue_at(int track, double pos, std::string &speaker_out) {
        if (!cue) return {};
        sqlite3_reset(cue);
        sqlite3_bind_int(cue, 1, track);
        sqlite3_bind_double(cue, 2, pos);
        sqlite3_bind_double(cue, 3, pos);
        std::string text;
        if (sqlite3_step(cue) == SQLITE_ROW) {
            const unsigned char *zh = sqlite3_column_text(cue, 2);
            const unsigned char *src = sqlite3_column_text(cue, 3);
            const unsigned char *speaker = sqlite3_column_text(cue, 4);
            if (zh && zh[0]) text = reinterpret_cast<const char *>(zh);
            else if (src) text = reinterpret_cast<const char *>(src);
            if (speaker) speaker_out = reinterpret_cast<const char *>(speaker);
        }
        return text;
    }

    std::vector<double> durations() {
        std::vector<double> out;
        sqlite3_stmt *st = nullptr;
        if (sqlite3_prepare_v2(db, "SELECT n, duration FROM tracks ORDER BY n", -1, &st, nullptr) != SQLITE_OK) {
            return out;
        }
        int max_n = -1;
        std::vector<std::pair<int, double>> rows;
        while (sqlite3_step(st) == SQLITE_ROW) {
            int n = sqlite3_column_int(st, 0);
            double d = sqlite3_column_double(st, 1);
            rows.emplace_back(n, d);
            if (n > max_n) max_n = n;
        }
        sqlite3_finalize(st);
        out.assign(static_cast<size_t>(max_n + 1), 0.0);
        for (auto &r : rows) {
            if (r.first >= 0) out[static_cast<size_t>(r.first)] = r.second;
        }
        return out;
    }

    void close() {
        if (cue) sqlite3_finalize(cue);
        if (db) sqlite3_close(db);
        cue = nullptr;
        db = nullptr;
    }
};

struct Args {
    std::string packs;
    int rate = 48000;
    int channels = 2;
    int step_ms = 350;
    double silence_db = -65.0;
    int min_votes = 9;
    double margin = 1.55;
    bool verbose = false;
};

void usage() {
    std::fprintf(stderr,
        "recognize --packs DIR [--rate 48000] [--channels 2] [--step-ms 350]\n"
        "          [--silence-db -65] [--min-votes 9] [--margin 1.55] [--verbose]\n"
        "stdin: raw interleaved float32 little-endian PCM\n");
}

} // namespace

int main(int argc, char **argv) {
    Args a;
    for (int i = 1; i < argc; ++i) {
        std::string k = argv[i];
        auto next = [&](const char *name) -> const char * {
            if (i + 1 >= argc) {
                std::fprintf(stderr, "missing value for %s\n", name);
                std::exit(2);
            }
            return argv[++i];
        };
        if (k == "--packs") a.packs = next("--packs");
        else if (k == "--rate") a.rate = std::atoi(next("--rate"));
        else if (k == "--channels") a.channels = std::atoi(next("--channels"));
        else if (k == "--step-ms") a.step_ms = std::atoi(next("--step-ms"));
        else if (k == "--silence-db") a.silence_db = std::atof(next("--silence-db"));
        else if (k == "--min-votes") a.min_votes = std::atoi(next("--min-votes"));
        else if (k == "--margin") a.margin = std::atof(next("--margin"));
        else if (k == "--verbose") a.verbose = true;
        else if (k == "-h" || k == "--help") { usage(); return 0; }
        else { std::fprintf(stderr, "unknown arg: %s\n", k.c_str()); usage(); return 2; }
    }
    if (a.packs.empty()) { usage(); return 2; }

    std::signal(SIGINT, on_signal);
    std::signal(SIGTERM, on_signal);

    const char *kinds[4] = {"radio", "music", "npc", "police"};
    const int roles[4] = {0, 0, 1, 2};

    GS_Index *indices[4] = {nullptr, nullptr, nullptr, nullptr};
    SubStore stores[4];
    bool police_loaded = false;
    char err[512];

    GS_Session *session = gs_session_new();
    for (int i = 0; i < 3; ++i) {
        const std::string dir = a.packs + "/" + kinds[i];
        const std::string fp = dir + "/fp_index.bin";
        const std::string db = dir + "/subtitles.sqlite";
        err[0] = '\0';
        indices[i] = gs_index_open(fp.c_str(), err, sizeof(err));
        if (!indices[i]) {
            std::fprintf(stderr, "[recognize] open %s failed: %s\n", fp.c_str(), err);
            return 1;
        }
        if (!stores[i].open(db)) {
            std::fprintf(stderr, "[recognize] open %s failed\n", db.c_str());
            return 1;
        }
        const auto durs = stores[i].durations();
        if (!durs.empty()) {
            gs_index_set_durations(indices[i], durs.data(), durs.size());
        }
        gs_session_add_index(session, indices[i], roles[i]);
        std::fprintf(stderr, "[recognize] %s: tracks=%u\n", kinds[i], gs_index_track_count(indices[i]));
    }

    err[0] = '\0';
    if (!gs_session_prepare(session, a.rate, a.channels, err, sizeof(err))) {
        std::fprintf(stderr, "[recognize] prepare failed: %s\n", err);
        return 1;
    }
    gs_session_configure(session, a.silence_db, a.min_votes, a.margin, 1.0);

    const std::string conv = a.packs + "/npc/conversations.bin";
    err[0] = '\0';
    if (gs_session_attach_npc_conversations(session, conv.c_str(), err, sizeof(err))) {
        std::fprintf(stderr, "[recognize] npc conversations attached\n");
    } else if (a.verbose) {
        std::fprintf(stderr, "[recognize] npc conversations not attached: %s\n", err);
    }

    // 警用包（可选）：police/fp_index.bin + police/subtitles.sqlite
    {
        const std::string police_dir = a.packs + "/police";
        const std::string police_fp = police_dir + "/fp_index.bin";
        const std::string police_db = police_dir + "/subtitles.sqlite";
        FILE *probe = std::fopen(police_fp.c_str(), "rb");
        if (probe) {
            std::fclose(probe);
            if (stores[3].open(police_db)) {
                const auto durs = stores[3].durations();
                err[0] = '\0';
                if (gs_session_attach_police(session, police_fp.c_str(), police_dir.c_str(),
                                             durs.empty() ? nullptr : durs.data(), durs.size(),
                                             3, err, sizeof(err))) {
                    gs_session_set_police_enabled(session, 1);
                    police_loaded = true;
                    std::fprintf(stderr, "[recognize] police attached (tracks=%zu)\n", durs.size());
                } else {
                    std::fprintf(stderr, "[recognize] police attach failed: %s\n", err);
                }
            } else {
                std::fprintf(stderr, "[recognize] police subtitles missing: %s\n", police_db.c_str());
            }
        }
    }

    std::fprintf(stderr, "[recognize] ready: rate=%d channels=%d\n", a.rate, a.channels);

    const size_t chunk_frames = static_cast<size_t>(a.rate / 100);   // 10ms
    std::vector<float> buf(chunk_frames * static_cast<size_t>(a.channels));
    double next_step = now_sec() + a.step_ms / 1000.0;

    int last_lib = -1;
    int last_track = -1;
    double last_pos = -1;

    while (!g_stop) {
        const size_t want = buf.size() * sizeof(float);
        size_t got = std::fread(buf.data(), 1, want, stdin);
        if (got == 0) {
            if (std::feof(stdin)) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
            continue;
        }
        const size_t frames = got / (sizeof(float) * static_cast<size_t>(a.channels));
        if (frames > 0) {
            gs_session_push_interleaved_float(session, buf.data(), frames);
        }

        const double t = now_sec();
        if (t >= next_step) {
            next_step = t + a.step_ms / 1000.0;
            GS_StepSnapshot snap{};
            gs_session_step(session, t, &snap);

            const int lib = static_cast<int>(snap.lib_index);
            const int track = static_cast<int>(snap.track_n);
            const bool locked = snap.state >= 1.5;
            const bool changed = locked && (lib != last_lib || track != last_track ||
                                            std::fabs(snap.pos_sec - last_pos) > 0.4);
            if (changed && lib >= 0 && lib < 4 && track > 0 && (lib < 3 || police_loaded)) {
                std::string speaker;
                const std::string text = stores[lib].cue_at(track, snap.pos_sec, speaker);
                if (!text.empty()) {
                    std::printf(
                        "{\"kind\":\"subtitle\",\"lib\":%d,\"track\":%d,\"pos\":%.3f,"
                        "\"votes\":%d,\"state\":%d,\"speaker\":\"%s\",\"text\":\"%s\"}\n",
                        lib, track, snap.pos_sec, static_cast<int>(snap.votes),
                        static_cast<int>(snap.state), json_escape(speaker).c_str(),
                        json_escape(text).c_str());
                    std::fflush(stdout);
                }
                last_lib = lib;
                last_track = track;
                last_pos = snap.pos_sec;
            }
            if (a.verbose) {
                std::fprintf(stderr,
                    "[recognize] state=%d lib=%d track=%d pos=%.2f votes=%d level=%.1fdB ms=%.0f\n",
                    static_cast<int>(snap.state), lib, track, snap.pos_sec,
                    static_cast<int>(snap.votes), snap.level_db, snap.match_ms);
            }
        }
    }

    gs_session_destroy(session);
    for (int i = 0; i < 4; ++i) {
        stores[i].close();
        if (indices[i]) gs_index_close(indices[i]);
    }
    std::fprintf(stderr, "[recognize] bye\n");
    return 0;
}
