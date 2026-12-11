"""Unit & API tests for Daily v0.1 (zero presets, signed +/- routing, cycle guard, retro & hypothesis math)."""
from __future__ import annotations

import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from daily.analytics import compute_analysis_board, compute_day_summary, export_tabpfn_features_csv
from daily.app import create_app
from daily.db import (
    create_habit,
    init_db,
    list_habits,
    log_event,
    log_retro_batch,
    upsert_edge,
)
from daily.nudges import NudgeScheduler


class TestDailyCore(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "test_daily.db"
        init_db(self.db)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_zero_presets_on_fresh_db(self) -> None:
        self.assertEqual(list_habits(db_path=self.db), [])

    def test_signed_rollup_positive_negative_and_cycle_safe(self) -> None:
        kreativ = create_habit("Kreativ", kind="min", target=2, db_path=self.db)
        malen = create_habit("Bild gemalt", kind="neutral", db_path=self.db)
        musik = create_habit("Musik gemacht", kind="neutral", db_path=self.db)
        fokus = create_habit("Fokus", kind="min", target=3, db_path=self.db)
        espresso = create_habit("Espresso", kind="max", target=1, db_path=self.db)

        upsert_edge(malen["id"], kreativ["id"], "rollup", +1.0, db_path=self.db)
        upsert_edge(musik["id"], kreativ["id"], "rollup", +1.0, db_path=self.db)
        upsert_edge(espresso["id"], fokus["id"], "rollup", -1.0, db_path=self.db)
        # Deliberate cycle: Kreativ -> Malen must NOT infinite-loop!
        upsert_edge(kreativ["id"], malen["id"], "rollup", +1.0, db_path=self.db)

        day = "2026-11-25"
        log_event(malen["id"], 1.0, f"{day}T14:00:00", db_path=self.db)
        log_event(musik["id"], 1.0, f"{day}T15:00:00", db_path=self.db)
        log_event(fokus["id"], 3.0, f"{day}T11:00:00", db_path=self.db)
        log_event(espresso["id"], 1.0, f"{day}T16:00:00", db_path=self.db)

        summary = compute_day_summary(day=day, db_path=self.db)
        by_id = {h["id"]: h for h in summary["habits"]}

        self.assertEqual(by_id[kreativ["id"]]["direct"], 0.0)
        self.assertEqual(by_id[kreativ["id"]]["routed"], 2.0)
        self.assertEqual(by_id[kreativ["id"]]["effective"], 2.0)
        self.assertEqual(by_id[kreativ["id"]]["status"], "met")

        self.assertEqual(by_id[fokus["id"]]["direct"], 3.0)
        self.assertEqual(by_id[fokus["id"]]["routed"], -1.0)
        self.assertEqual(by_id[fokus["id"]]["effective"], 2.0)
        self.assertEqual(by_id[fokus["id"]]["status"], "in_progress")

        self.assertEqual(by_id[espresso["id"]]["status"], "warning")  # 1/1 = 100% of max limit

        # Multi-hop sign invariant:
        # (- then +) propagates deficit (e.g. smoke -0.6 -> sport +0.6 -> upgrade = -0.36),
        # while (- then -) must NEVER flip sign into phantom positive gain (sport -0.2 -> laundry != +0.12)!
        smoke = create_habit("Smoke", kind="max", db_path=self.db)
        sport = create_habit("Sport", kind="min", target=1, db_path=self.db)
        upgrade = create_habit("Upgrade", kind="min", target=1, db_path=self.db)
        laundry = create_habit("Laundry", kind="neutral", db_path=self.db)
        upsert_edge(smoke["id"], sport["id"], "rollup", -0.6, db_path=self.db)
        upsert_edge(sport["id"], upgrade["id"], "rollup", +0.6, db_path=self.db)
        upsert_edge(sport["id"], laundry["id"], "rollup", -0.2, db_path=self.db)

        day2 = "2026-11-26"
        log_event(smoke["id"], 1.0, f"{day2}T10:00:00", db_path=self.db)
        sum2 = compute_day_summary(day=day2, db_path=self.db)
        by2 = {h["id"]: h for h in sum2["habits"]}
        self.assertEqual(by2[sport["id"]]["routed"], -0.6)
        self.assertEqual(by2[upgrade["id"]]["routed"], -0.36)
        self.assertEqual(by2[upgrade["id"]]["contributors"][0]["via"], ["Sport"])
        self.assertEqual(by2[laundry["id"]]["routed"], 0.0)

        # Direct positive Sport (+1) still applies its -0.2 cost onto Laundry cleanly
        log_event(sport["id"], 1.0, f"{day2}T12:00:00", db_path=self.db)
        sum3 = compute_day_summary(day=day2, db_path=self.db)
        by3 = {h["id"]: h for h in sum3["habits"]}
        self.assertEqual(by3[laundry["id"]]["routed"], -0.2)

    def test_retro_batch_spreads_timestamps_across_window(self) -> None:
        code = create_habit("Programmieren", kind="neutral", db_path=self.db)
        lesen = create_habit("Buch lesen", kind="neutral", db_path=self.db)

        created = log_retro_batch(
            items=[{"habit_id": code["id"], "amount": 2}, {"habit_id": lesen["id"], "amount": 1}],
            window_minutes=180,
            end_at="2026-11-25T16:00:00",
            note="Nachmittagsblock",
            db_path=self.db,
        )
        self.assertEqual(len(created), 2)
        t0 = datetime.fromisoformat(created[0]["occurred_at"])
        t1 = datetime.fromisoformat(created[1]["occurred_at"])
        self.assertGreater(t0, datetime.fromisoformat("2026-11-25T13:00:00"))
        self.assertLess(t1, datetime.fromisoformat("2026-11-25T16:00:00"))
        self.assertLess(t0, t1)

    def test_hypothesis_vs_reality_surprising_reversal_and_csv(self) -> None:
        espresso = create_habit("Espresso", kind="max", target=1, nudge_enabled=True, nudge_lead_min=20, db_path=self.db)
        malen = create_habit("Malen", kind="min", target=1, db_path=self.db)
        # User hypothesizes afternoon espresso hurts painting (-1), but data shows it actually INCREASES painting!
        upsert_edge(espresso["id"], malen["id"], "hypothesis", -1.0, context_window="afternoon", note="bremst?", db_path=self.db)

        base = date.today() - timedelta(days=5)
        for i in range(6):
            d = (base + timedelta(days=i)).isoformat()
            if i < 3:
                log_event(espresso["id"], 1.0, f"{d}T15:00:00", db_path=self.db)
                log_event(malen["id"], 2.0, f"{d}T16:00:00", db_path=self.db)
            else:
                log_event(malen["id"], 0.0, f"{d}T16:00:00", db_path=self.db)

        board = compute_analysis_board(days=30, db_path=self.db)
        self.assertEqual(board["observed_days"], 6)
        self.assertEqual(len(board["hypotheses"]), 1)
        h_eval = board["hypotheses"][0]
        self.assertEqual(h_eval["verdict"], "surprising")
        self.assertAlmostEqual(h_eval["avg_with"], 2.0)
        self.assertAlmostEqual(h_eval["avg_without"], 0.0)

        # Peak rhythm should be ~15:00 with pre-trigger nudge at 14:40
        e_rhythm = next(r for r in board["rhythms"] if r["habit_id"] == espresso["id"])
        self.assertEqual(e_rhythm["peak_time"], "15:00")
        self.assertEqual(e_rhythm["nudge_time"], "14:40")

        # CSV export for TabPFN/XGBoost
        csv_text = export_tabpfn_features_csv(db_path=self.db)
        self.assertIn("espresso__afternoon", csv_text)
        self.assertIn("malen__effective", csv_text)
        self.assertEqual(len(csv_text.strip().splitlines()), 7)  # header + 6 days

    def test_api_end_to_end_and_nudge_scheduler(self) -> None:
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        self.assertEqual(client.get("/api/health").status_code, 200)
        r = client.post("/api/habits", json={"name": "Kochen", "kind": "min", "target": 2})
        self.assertEqual(r.status_code, 200)
        hid = r.json()["id"]

        r2 = client.post("/api/events", json={"habit_id": hid, "amount": 1})
        self.assertEqual(r2.status_code, 200)
        today = client.get("/api/today").json()
        self.assertEqual(today["habits"][0]["effective"], 1.0)
        self.assertEqual(client.get("/api/export/features.csv").status_code, 200)

        # Quiet hours check on NudgeScheduler (no crash)
        sched = NudgeScheduler(self.db)
        fired_quiet = sched.evaluate_once(now=datetime(2026, 11, 25, 2, 0, 0))
        self.assertEqual(fired_quiet, [])

    def test_tabpfn_discovers_ai_assumptions_and_contextual_nudges(self) -> None:
        from unittest.mock import patch

        kaffee = create_habit("Kaffee", kind="max", target=1, nudge_enabled=True, nudge_alternatives="Spaziergang", db_path=self.db)
        malen = create_habit("Malen", kind="min", target=1, db_path=self.db)
        kochen = create_habit("Kochen", kind="min", target=1, db_path=self.db)

        # Create 14 realistic days with independent factors (not 100% collinear):
        # - Whenever Kaffee happens in afternoon (15:00), Malen jumps to 3.0; evening Kaffee (19:00) -> Malen 0.0
        # - Kochen happens independently on a varied schedule and predicts evening Kaffee @19:00
        pattern = [
            # (kaffee_hour, kochen_done, malen_val)
            (15, True, 3.0),
            (19, True, 0.0),
            (15, False, 3.0),
            (None, False, 0.0),
            (19, True, 0.0),
            (15, True, 3.0),
            (19, True, 0.0),
            (None, False, 0.0),
            (15, False, 3.0),
            (19, True, 0.0),
            (15, False, 3.0),
            (19, True, 0.0),
            (None, False, 0.0),
            (15, True, 3.0),
        ]
        base = date.today() - timedelta(days=len(pattern))
        for i, (kh, cooked, m_val) in enumerate(pattern):
            d = (base + timedelta(days=i)).isoformat()
            if cooked:
                log_event(kochen["id"], 1.0, f"{d}T13:00:00", db_path=self.db)
            if kh is not None:
                log_event(kaffee["id"], 1.0, f"{d}T{kh:02d}:00:00", db_path=self.db)
            log_event(malen["id"], m_val, f"{d}T16:30:00", db_path=self.db)

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        analysis = client.get("/api/analysis?days=30").json()
        ai = analysis["ai"]
        self.assertIn(ai["engine"], ("tabpfn-v2", "xgboost"))
        self.assertEqual(ai["status"], "ready")
        self.assertGreaterEqual(len(ai["assumptions"]), 1)

        # Must surface Kaffee -> Malen marked explicitly as an AI assumption
        match = next(
            (a for a in ai["assumptions"] if a["source_id"] == kaffee["id"] and a["target_id"] == malen["id"]),
            None,
        )
        self.assertIsNotNone(match)
        self.assertTrue(match["is_ai_assumption"])
        self.assertGreater(match["predicted_delta"], 0.5)
        self.assertEqual(match["context_window"], "afternoon")
        self.assertFalse(match["already_saved"])

        # Adopt AI suggestion as a user hypothesis -> must now show already_saved=True
        adopt = client.post(
            "/api/edges",
            json={
                "source_id": match["source_id"],
                "target_id": match["target_id"],
                "relation_type": "hypothesis",
                "weight": match["direction"],
                "context_window": match["context_window"],
                "note": "KI-Annahme",
            },
        )
        self.assertEqual(adopt.status_code, 200)
        analysis2 = client.get("/api/analysis?days=30").json()
        match2 = next(
            a for a in analysis2["ai"]["assumptions"] if a["source_id"] == kaffee["id"] and a["target_id"] == malen["id"]
        )
        self.assertTrue(match2["already_saved"])

        # Switch notification mode to 'tabpfn' via API and test contextual scheduler
        s_resp = client.patch("/api/settings", json={"nudge_mode": "tabpfn", "tabpfn_threshold": 0.45})
        self.assertEqual(s_resp.status_code, 200)
        self.assertEqual(s_resp.json()["nudge_mode"], "tabpfn")

        # Today: we cooked at 13:00 -> TabPFN learned Kochen@13 -> Kaffee@19, NOT @10
        today_iso = date.today().isoformat()
        log_event(kochen["id"], 1.0, f"{today_iso}T13:00:00", db_path=self.db)

        sched = NudgeScheduler(self.db)
        with patch("daily.nudges.send_desktop_notification", return_value=True):
            morning_fired = sched.evaluate_once(now=datetime.fromisoformat(f"{today_iso}T10:00:00"))
            evening_fired = sched.evaluate_once(now=datetime.fromisoformat(f"{today_iso}T18:00:00"))

        self.assertFalse(any(f["type"] == "tabpfn_nudge" for f in morning_fired))
        self.assertTrue(any(f["type"] == "tabpfn_nudge" and f["habit_id"] == kaffee["id"] for f in evening_fired))

        # Tomorrow 24h forecast & calibration table must be populated
        self.assertIn(kaffee["id"], ai["tomorrow"])
        self.assertEqual(len(ai["tomorrow"][kaffee["id"]]["ai_hours"]), 24)
        self.assertGreaterEqual(len(ai["calibration"]), 3)
        self.assertIsNotNone(ai["overall_mae"])

        # Decoupled accounting vs. patterns: /api/today MUST stay pure manual Zählt-zu (never phantom AI counts),
        # while /api/patterns surfaces the empirical TabPFN 'leads-to' pattern Kaffee -> Malen separately!
        log_event(kaffee["id"], 1.0, f"{today_iso}T15:00:00", db_path=self.db)
        today_res = client.get(f"/api/today?day={today_iso}").json()
        self.assertEqual(today_res["routing_mode"], "observed")
        self.assertEqual(client.get("/api/settings").json()["nudge_mode"], "tabpfn")

        malen_today = next(h for h in today_res["habits"] if h["id"] == malen["id"])
        self.assertEqual(malen_today["routed"], 0.0)
        self.assertFalse(any(c.get("is_ai") for c in malen_today["contributors"]))

        pats_res = client.get(f"/api/patterns?day={today_iso}").json()
        km_pat = next(
            (p for p in pats_res.get("patterns", []) if p["source_id"] == kaffee["id"] and p["target_id"] == malen["id"]),
            None,
        )
        self.assertIsNotNone(km_pat)
        self.assertEqual(km_pat["relation_type"], "pattern")
        self.assertTrue(bool(km_pat["is_ai"]))
        self.assertGreater(float(km_pat["delta"]), 0.5)

    def test_day1_forecast_and_habit_reorder(self) -> None:
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        h1 = client.post("/api/habits", json={"name": "Gesundheit", "kind": "min", "target": 2}).json()
        h2 = client.post("/api/habits", json={"name": "Kaffee", "kind": "max", "target": 1}).json()
        today_iso = date.today().isoformat()
        client.post("/api/events", json={"habit_id": h2["id"], "amount": 1, "occurred_at": f"{today_iso}T17:00:00"})

        # Reorder habits -> Kaffee first, Gesundheit second
        ro = client.post("/api/habits/reorder", json={"habit_ids": [h2["id"], h1["id"]]})
        self.assertEqual(ro.status_code, 200)
        ids = [h["id"] for h in ro.json()["habits"]]
        self.assertEqual(ids, [h2["id"], h1["id"]])

        # Day-1 analysis immediately predicts tomorrow's 24h curve & calibration error without warmup lockout
        an = client.get("/api/analysis").json()
        self.assertEqual(an["ai"]["status"], "ready")
        self.assertIsNotNone(an["ai"]["tomorrow"][h2["id"]]["ai_peak_hour"])
        self.assertEqual(len(an["ai"]["calibration"]), 2)
        self.assertIsNotNone(an["ai"]["overall_mae"])

    def test_graph_notification_options_archive_history_and_idempotent_sync(self) -> None:
        from daily.nudges import resolve_notification_options

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        kreativ = client.post("/api/habits", json={"name": "Kreativität", "kind": "min", "target": 1}).json()
        buch = client.post("/api/habits", json={"name": "Buch: Dune", "kind": "neutral"}).json()
        malen = client.post("/api/habits", json={"name": "Malen", "kind": "neutral"}).json()
        client.post("/api/edges", json={"source_id": buch["id"], "target_id": kreativ["id"], "relation_type": "rollup", "weight": 1})
        client.post("/api/edges", json={"source_id": malen["id"], "target_id": kreativ["id"], "relation_type": "rollup", "weight": 1})

        # Options for Kreativität must include both linked cards (untouched today first!)
        today_iso = date.today().isoformat()
        client.post("/api/events", json={"habit_id": malen["id"], "amount": 1, "occurred_at": f"{today_iso}T14:00:00"})
        meta = client.get("/api/habits").json()
        opts = resolve_notification_options(kreativ, meta["habits"], meta["edges"], {malen["id"]: 1.0})
        self.assertEqual(opts[0], "Buch: Dune")  # untouched today surfaces first!
        self.assertIn("Malen", opts)

        # Log Buch: Dune, then archive ("Fertig") -> disappears from Today & options, but Kreativität keeps its +1 rollup!
        client.post("/api/events", json={"habit_id": buch["id"], "amount": 1, "occurred_at": f"{today_iso}T15:00:00"})
        client.patch(f"/api/habits/{buch['id']}", json={"archived": True})
        today = client.get(f"/api/today?day={today_iso}").json()
        active_ids = [h["id"] for h in today["habits"]]
        self.assertNotIn(buch["id"], active_ids)
        k_card = next(h for h in today["habits"] if h["id"] == kreativ["id"])
        self.assertEqual(k_card["effective"], 2.0)  # Malen + archived Buch: Dune still preserved!

        meta_after = client.get("/api/habits").json()
        opts_after = resolve_notification_options(kreativ, meta_after["habits"], meta_after["edges"], {})
        self.assertNotIn("Buch: Dune", opts_after)

        # Offline-first idempotent delta sync via client_uuid (retrying twice must NEVER duplicate!)
        sync_payload = {
            "device_id": "pixel-9",
            "mutations": {
                "events": [
                    {
                        "habit_id": malen["id"],
                        "amount": 1.0,
                        "occurred_at": f"{today_iso}T16:00:00",
                        "source": "tap",
                        "client_uuid": "offline-uuid-abc-123",
                    }
                ]
            },
        }
        s1 = client.post("/api/sync", json=sync_payload)
        s2 = client.post("/api/sync", json=sync_payload)
        self.assertEqual(s1.status_code, 200)
        self.assertEqual(s2.status_code, 200)
        m_card = next(h for h in client.get(f"/api/today?day={today_iso}").json()["habits"] if h["id"] == malen["id"])
        self.assertEqual(m_card["direct"], 2.0)  # 1 original + 1 synced (NOT 3!)

        # Sync pairing info + QR SVG + PWA endpoints
        info = client.get("/api/sync/info").json()
        self.assertTrue(len(info["sync_token"]) >= 12)
        self.assertIn("<svg", info["qr_svg"])
        self.assertEqual(client.get("/manifest.webmanifest").status_code, 200)
        self.assertEqual(client.get("/sw.js").status_code, 200)
        self.assertEqual(client.get("/icon.svg").status_code, 200)

    def test_momentaufnahme_sparse_nans_tabpfn_and_fixed_anchor_reminders(self) -> None:
        from unittest.mock import patch

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        # 5 scientific EMA axes seeded automatically + custom axis creation + hiding
        dims = client.get("/api/state/dimensions").json()["dimensions"]
        dim_ids = [d["id"] for d in dims]
        for expected in ("stimmung", "mental-fit", "stress", "anspannung", "antrieb"):
            self.assertIn(expected, dim_ids)

        custom = client.post("/api/state/dimensions", json={"name": "Schlafqualität", "low_label": "0", "high_label": "stark"})
        self.assertEqual(custom.status_code, 200)

        # Create habits with fixed anchor reminders: Kochen daily at 13:00, Wäsche only Tue (1) at 18:00
        kochen = client.post(
            "/api/habits",
            json={"name": "Kochen", "kind": "min", "target": 1, "reminder_time": "13:00", "reminder_days": "0,1,2,3,4,5,6"},
        ).json()
        waesche = client.post(
            "/api/habits",
            json={"name": "Wäsche", "kind": "neutral", "reminder_time": "18:00", "reminder_days": "1"},
        ).json()
        self.assertEqual(kochen["reminder_time"], "13:00")
        self.assertEqual(waesche["reminder_days"], "1")

        # Log 10 days of Kochen vs non-Kochen, with SPARSE snapshots (only 6 of 10 days filled, half empty -> true NaNs!)
        base = date.today() - timedelta(days=10)
        for i in range(10):
            d = (base + timedelta(days=i)).isoformat()
            cooked = i % 2 == 0
            if cooked:
                client.post("/api/events", json={"habit_id": kochen["id"], "amount": 1, "occurred_at": f"{d}T13:10:00"})
            else:
                client.post("/api/events", json={"habit_id": waesche["id"], "amount": 1, "occurred_at": f"{d}T18:10:00"})
            if i < 6:
                # Sparse: only rate mental-fit on these 6 days (other axes omitted -> NaN!)
                client.post(
                    "/api/snapshots",
                    json={
                        "ratings": {"mental-fit": 5 if cooked else 2},
                        "causes": [kochen["id"]] if cooked else [],
                        "occurred_at": f"{d}T17:00:00",
                    },
                )

        # Analysis must run cleanly with true NaNs AND surface Kochen -> Mental fit (+) + 15-day state_curves!
        an = client.get("/api/analysis?days=30").json()
        self.assertEqual(an["ai"]["status"], "ready")
        state_hit = next(
            (a for a in an["ai"]["assumptions"] if a.get("is_state_target") and a["target_id"] == "state:mental-fit"),
            None,
        )
        self.assertIsNotNone(state_hit)
        self.assertGreater(state_hit["predicted_delta"], 0.5)

        mf_curve = next(c for c in an["ai"]["state_curves"] if c["id"] == "mental-fit")
        self.assertEqual(len(mf_curve["dates"]), 15)  # 14 days + tomorrow
        self.assertEqual(mf_curve["rated_count"], 6)
        self.assertTrue(all(v is not None and 1.0 <= v <= 5.0 for v in mf_curve["ai_curve"]))
        self.assertTrue(any(v is None for v in mf_curve["actual"]))  # sporadic gaps stay true None!

        # CSV export includes state__mental-fit with empty cells on unrated days
        csv_text = client.get("/api/export/features.csv").text
        self.assertIn("state__mental-fit", csv_text)

        # Fixed anchor reminder test: future unlogged Tuesday 2030-01-08 (weekday=1) at 13:00 fires Kochen;
        # 18:00 fires Wäsche; Wednesday 2030-01-09 (weekday=2) at 18:00 does NOT fire Wäsche!
        sched = NudgeScheduler(self.db)
        with patch("daily.nudges.send_desktop_notification", return_value=True):
            tue_13 = sched.evaluate_once(now=datetime(2030, 1, 8, 13, 0, 0))
            tue_18 = sched.evaluate_once(now=datetime(2030, 1, 8, 18, 0, 0))
            wed_18 = sched.evaluate_once(now=datetime(2030, 1, 9, 18, 0, 0))

        self.assertTrue(any(f["type"] == "fixed_anchor" and f["habit_id"] == kochen["id"] for f in tue_13))
        self.assertTrue(any(f["type"] == "fixed_anchor" and f["habit_id"] == waesche["id"] for f in tue_18))
        self.assertFalse(any(f["type"] == "fixed_anchor" and f["habit_id"] == waesche["id"] for f in wed_18))

        # Offline snapshot sync is idempotent via client_uuid
        snap_sync = {
            "device_id": "iphone",
            "mutations": {
                "snapshots": [
                    {
                        "ratings": {"stress": 4},
                        "note": "Bahn verspätet",
                        "occurred_at": f"{date.today().isoformat()}T16:30:00",
                        "client_uuid": "snap-uuid-999",
                    }
                ]
            },
        }
        client.post("/api/sync", json=snap_sync)
        client.post("/api/sync", json=snap_sync)
        today_snaps = client.get(f"/api/today?day={date.today().isoformat()}").json()["snapshots"]
        self.assertEqual(len([s for s in today_snaps if s.get("client_uuid") == "snap-uuid-999"]), 1)

    def test_merge_habit_transfers_events_snapshots_and_edges_cleanly(self) -> None:
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        prog = client.post("/api/habits", json={"name": "Programmieren", "kind": "min", "target": 2}).json()
        coding = client.post("/api/habits", json={"name": "Coding", "kind": "neutral"}).json()
        fokus = client.post("/api/habits", json={"name": "Fokus", "kind": "min", "target": 3}).json()

        # Coding routes +1 to Fokus and has events + snapshot cause
        client.post("/api/edges", json={"source_id": coding["id"], "target_id": fokus["id"], "relation_type": "rollup", "weight": 1})
        today_iso = date.today().isoformat()
        client.post("/api/events", json={"habit_id": prog["id"], "amount": 1, "occurred_at": f"{today_iso}T10:00:00"})
        client.post("/api/events", json={"habit_id": coding["id"], "amount": 2, "occurred_at": f"{today_iso}T14:00:00", "note": ""})
        client.post("/api/snapshots", json={"ratings": {"mental-fit": 4}, "causes": [coding["id"]], "occurred_at": f"{today_iso}T15:00:00"})

        # Merge Coding -> Programmieren
        m = client.post(f"/api/habits/{coding['id']}/merge", json={"target_id": prog["id"], "tag_notes": True})
        self.assertEqual(m.status_code, 200)
        mj = m.json()
        self.assertEqual(mj["moved_events"], 1)
        self.assertEqual(mj["updated_snapshots"], 1)
        self.assertEqual(mj["moved_edges"], 1)

        # Coding is gone; Programmieren now has direct=3.0 (1+2), Fokus gets +3.0 routed from Programmieren,
        # transferred event has note "aus: Coding", and snapshot cause is remapped to Programmieren!
        today = client.get(f"/api/today?day={today_iso}").json()
        ids = [h["id"] for h in today["habits"]]
        self.assertNotIn(coding["id"], ids)
        p_card = next(h for h in today["habits"] if h["id"] == prog["id"])
        f_card = next(h for h in today["habits"] if h["id"] == fokus["id"])
        self.assertEqual(p_card["direct"], 3.0)
        self.assertEqual(f_card["routed"], 3.0)
        self.assertTrue(any(ev["note"] == "aus: Coding" and ev["habit_id"] == prog["id"] for ev in today["events"]))
        self.assertEqual(today["snapshots"][0]["causes"], [prog["id"]])

    def test_e2ee_aes256gcm_cross_compat_python_webcrypto_and_crdt_merge(self) -> None:
        import json
        import subprocess
        from daily.e2ee import (
            build_e2ee_pairing_bundle,
            decrypt_vault_payload,
            encrypt_vault_payload,
            export_local_state_for_vault,
            generate_e2ee_key,
            merge_remote_state_into_db,
        )

        # Device A (PC): create habit + event
        kochen = create_habit("Kochen", kind="min", target=2, db_path=self.db)
        today_iso = date.today().isoformat()
        log_event(kochen["id"], 1.0, f"{today_iso}T13:00:00", note="PC-Log", client_uuid="pc-ev-1", db_path=self.db)

        key = generate_e2ee_key()
        payload_a = export_local_state_for_vault(self.db)
        env_py = encrypt_vault_payload(payload_a, key)
        self.assertEqual(env_py["alg"], "AES-256-GCM")
        # Plaintext habit name must NEVER appear in ciphertext envelope!
        self.assertNotIn("Kochen", json.dumps(env_py))

        # Cross-runtime verification: Node WebCrypto decrypts Python AES-256-GCM, merges an offline phone tap,
        # re-encrypts with WebCrypto AES-256-GCM, and Python decrypts + merges back into SQLite!
        node_script = """
        const e2ee = require('./static/e2ee-sync.js');
        (async () => {
          const inp = JSON.parse(process.argv[1]);
          const dec = await e2ee.decryptPayload(inp.env, inp.key);
          const phoneDb = { habits: [], edges: [], events: [], snapshots: [], state_dimensions: [], settings: {}, next_id: 1 };
          const merged = e2ee.mergeDatabases(phoneDb, dec);
          merged.events.push({
            id: 999,
            habit_id: 'kochen',
            amount: 1,
            occurred_at: inp.today + 'T18:00:00',
            window_minutes: 0,
            source: 'tap',
            note: 'Handy-Mobilfunk',
            client_uuid: 'phone-ev-2',
            created_at: inp.today + 'T18:00:00',
            updated_at: inp.today + 'T18:00:00',
            deleted_at: null,
          });
          const outEnv = await e2ee.encryptPayload(merged, inp.key);
          process.stdout.write(JSON.stringify(outEnv));
        })().catch(e => { console.error(e); process.exit(1); });
        """
        proc = subprocess.run(
            ["node", "-e", node_script, json.dumps({"env": env_py, "key": key, "today": today_iso})],
            cwd=str(Path(__file__).resolve().parent.parent),
            capture_output=True,
            text=True,
            check=True,
        )
        env_js = json.loads(proc.stdout)
        self.assertNotIn("Handy-Mobilfunk", proc.stdout)

        # Python decrypts JS WebCrypto envelope & merges conflict-free into PC DB!
        decrypted_from_phone = decrypt_vault_payload(env_js, key)
        stats = merge_remote_state_into_db(decrypted_from_phone, db_path=self.db)
        self.assertEqual(stats["events"], 1)

        # PC now has BOTH events (direct=2.0), zero duplicates even if merged again!
        merge_remote_state_into_db(decrypted_from_phone, db_path=self.db)
        summary = compute_day_summary(day=today_iso, db_path=self.db)
        k_card = next(h for h in summary["habits"] if h["id"] == kochen["id"])
        self.assertEqual(k_card["direct"], 2.0)

        # Pairing bundle uses URL fragment (#e2ee=...) — never query string!
        bundle = build_e2ee_pairing_bundle({"provider": "gist", "gist_id": "abc123", "auth_token": "tok", "key_b64u": key})
        self.assertIn("/#e2ee=", bundle["pair_url"])
        self.assertIn("<svg", bundle["qr_svg"])

    def test_period_targets_liquid_ode_multiscale_and_followup(self) -> None:
        from unittest.mock import patch

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        # 1. Weekly & Monthly period targets (no ugly 0.3/day fractions!)
        sport = client.post(
            "/api/habits",
            json={"name": "Sport", "kind": "min", "target": 3, "target_period": "week"},
        ).json()
        waesche = client.post(
            "/api/habits",
            json={"name": "Wäsche", "kind": "min", "target": 4, "target_period": "month"},
        ).json()
        kochen = client.post(
            "/api/habits",
            json={
                "name": "Kochen",
                "kind": "min",
                "target": 1,
                "reminder_time": "13:00",
                "reminder_days": "0,1,2,3,4,5,6",
            },
        ).json()
        self.assertEqual(sport["target_period"], "week")
        self.assertEqual(waesche["target_period"], "month")

        # Mon 2026-11-23 + Wed 2026-11-25 in same ISO week
        mon_iso = "2026-11-23"
        wed_iso = "2026-11-25"
        client.post("/api/events", json={"habit_id": sport["id"], "amount": 1, "occurred_at": f"{mon_iso}T10:00:00"})
        client.post("/api/events", json={"habit_id": sport["id"], "amount": 1, "occurred_at": f"{wed_iso}T14:00:00"})
        client.post("/api/events", json={"habit_id": waesche["id"], "amount": 2, "occurred_at": "2026-11-05T12:00:00"})
        client.post("/api/events", json={"habit_id": waesche["id"], "amount": 2, "occurred_at": f"{wed_iso}T15:00:00"})

        wed_summary = client.get(f"/api/today?day={wed_iso}").json()
        s_card = next(h for h in wed_summary["habits"] if h["id"] == sport["id"])
        w_card = next(h for h in wed_summary["habits"] if h["id"] == waesche["id"])
        self.assertEqual(s_card["effective"], 1.0)
        self.assertEqual(s_card["period_effective"], 2.0)
        self.assertEqual(s_card["status"], "in_progress")
        self.assertEqual(w_card["period_effective"], 4.0)
        self.assertEqual(w_card["status"], "met")

        # Log 3rd Sport on Wednesday -> weekly target met!
        client.post("/api/events", json={"habit_id": sport["id"], "amount": 1, "occurred_at": f"{wed_iso}T18:00:00"})
        s_card2 = next(h for h in client.get(f"/api/today?day={wed_iso}").json()["habits"] if h["id"] == sport["id"])
        self.assertEqual(s_card2["period_effective"], 3.0)
        self.assertEqual(s_card2["status"], "met")

        # 2. Continuous-Time Liquid Relaxation ODE ("Uhrwerk") + Multi-Scale (24h | 14T | 8W) Befinden curves
        today_iso = date.today().isoformat()
        for d_off in (4, 3, 2, 1):
            d_str = (date.today() - timedelta(days=d_off)).isoformat()
            did_sport = d_off % 2 == 0
            if did_sport:
                client.post("/api/events", json={"habit_id": sport["id"], "amount": 1, "occurred_at": f"{d_str}T14:00:00"})
            client.post(
                "/api/snapshots",
                json={"ratings": {"stimmung": 5 if did_sport else 2}, "occurred_at": f"{d_str}T17:00:00"},
            )
        # Today: 2 exact snapshots + 1 habit impulse
        client.post("/api/snapshots", json={"ratings": {"stimmung": 2}, "occurred_at": f"{today_iso}T09:30:00"})
        client.post("/api/events", json={"habit_id": sport["id"], "amount": 1, "occurred_at": f"{today_iso}T14:00:00"})
        client.post("/api/snapshots", json={"ratings": {"stimmung": 5}, "occurred_at": f"{today_iso}T16:00:00"})

        an = client.get("/api/analysis?days=30").json()
        st_curve = next(c for c in an["ai"]["state_curves"] if c["id"] == "stimmung")
        self.assertIn(st_curve["ode_tau_hours"], (2.0, 6.0, 18.0, 48.0))
        self.assertEqual(len(st_curve["h24"]["hours"]), 49)
        self.assertEqual(len(st_curve["h24"]["ode"]), 49)
        self.assertEqual(len(st_curve["h24"]["tabpfn"]), 49)
        self.assertGreater(max(st_curve["h24"]["tabpfn"]) - min(st_curve["h24"]["tabpfn"]), 0.05)
        self.assertEqual(len(st_curve["h24"]["actual"]), 2)
        self.assertGreaterEqual(len(st_curve["h24"]["habit_ticks"]), 1)
        self.assertTrue(all(1.0 <= v <= 5.0 for v in st_curve["h24"]["ode"]))
        self.assertEqual(len(st_curve["d14"]["dates"]), 15)
        self.assertEqual(len(st_curve["d14"]["ode"]), 15)
        self.assertEqual(len(st_curve["d14"]["tabpfn"]), 15)
        self.assertEqual(len(st_curve["w8"]["labels"]), 8)
        self.assertEqual(len(st_curve["w8"]["ode"]), 8)
        self.assertEqual(len(st_curve["w8"]["tabpfn"]), 8)
        # Continuous pan/zoom timeline + fading future confidence (conf strictly decays into the future!)
        tl = st_curve["timeline"]
        self.assertGreater(len(tl["ode"]), 100)
        self.assertGreater(len(tl["tabpfn"]), 30)
        fut_ode = [p for p in tl["ode"] if p[0] > 24.0]
        self.assertGreater(len(fut_ode), 10)
        self.assertGreater(fut_ode[0][2], fut_ode[-1][2])  # confidence decays with horizon
        self.assertLess(fut_ode[0][3], fut_ode[-1][3])     # confidence ribbon widens with horizon

        # 3. Quiet +45m anchor follow-up: fires when unlogged, silent once logged or disabled!
        sched = NudgeScheduler(self.db)
        with patch("daily.nudges.send_desktop_notification", return_value=True):
            # Future unlogged day 2030-01-10 13:45 -> Kochen anchor 13:00 unlogged -> follow-up fires!
            f_unlogged = sched.evaluate_once(now=datetime(2030, 1, 10, 13, 45, 0))
            self.assertTrue(any(f["type"] == "anchor_followup" and f["habit_id"] == kochen["id"] for f in f_unlogged))

            # 2030-01-11 -> Kochen logged at 13:10 -> 13:45 stays completely silent!
            client.post("/api/events", json={"habit_id": kochen["id"], "amount": 1, "occurred_at": "2030-01-11T13:10:00"})
            f_logged = sched.evaluate_once(now=datetime(2030, 1, 11, 13, 45, 0))
            self.assertFalse(any(f["type"] == "anchor_followup" and f["habit_id"] == kochen["id"] for f in f_logged))

            # Turn off followup_enabled -> silent even when unlogged!
            client.patch("/api/settings", json={"followup_enabled": 0})
            f_disabled = sched.evaluate_once(now=datetime(2030, 1, 12, 13, 45, 0))
            self.assertFalse(any(f["type"] == "anchor_followup" for f in f_disabled))

    def test_note_hashtags_extracted_for_tabpfn_and_csv(self) -> None:
        from daily.analytics import extract_note_tags
        from daily.db import create_snapshot, list_edges, list_events, list_snapshots, list_state_dimensions
        from daily.ml import compute_ai_insights

        self.assertEqual(extract_note_tags("Deep session #Flow #FrischeLuft #x"), {"flow", "frischeluft"})
        h_focus = create_habit("Focus", kind="min", target=2, db_path=self.db)
        h_walk = create_habit("Walk", kind="neutral", db_path=self.db)

        for d_off in range(5, -1, -1):
            d_str = (date.today() - timedelta(days=d_off)).isoformat()
            is_flow = d_off % 2 == 0
            note = "Great focus #flow" if is_flow else ("One-off #rareonce" if d_off == 1 else "Normal day")
            log_event(h_focus["id"], 2.0 if is_flow else 1.0, occurred_at=f"{d_str}T11:00:00", note=note, db_path=self.db)
            if is_flow:
                log_event(h_walk["id"], 1.0, occurred_at=f"{d_str}T08:30:00", db_path=self.db)
            create_snapshot(
                ratings={"stimmung": 5 if is_flow else 2},
                note="#flow mood" if is_flow else "",
                occurred_at=f"{d_str}T18:00:00",
                db_path=self.db,
            )

        csv_text = export_tabpfn_features_csv(db_path=self.db)
        header = csv_text.splitlines()[0].split(",")
        self.assertIn("tag__flow", header)
        self.assertNotIn("tag__rareonce", header)

        ai = compute_ai_insights(
            list_habits(db_path=self.db),
            list_edges(db_path=self.db),
            list_events(db_path=self.db),
            snapshots=list_snapshots(db_path=self.db),
            state_dims=list_state_dimensions(db_path=self.db),
        )
        self.assertEqual(ai["status"], "ready")
        self.assertTrue(any(c["id"] == "stimmung" and c["rated_count"] == 6 for c in ai["state_curves"]))
        audit = ai["feature_audit"]
        self.assertEqual([t["tag"] for t in audit["active_tags"]], ["flow"])
        self.assertEqual([t["tag"] for t in audit["pending_tags"]], ["rareonce"])
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)
        hab_resp = client.get("/api/habits").json()
        self.assertTrue(any(t["tag"] == "flow" and t["ai_active"] for t in hab_resp["tags"]))
        self.assertTrue(any(t["tag"] == "rareonce" and not t["ai_active"] for t in hab_resp["tags"]))

    def test_active_session_toggle_half_block_rounding_and_e2ee_sync(self) -> None:
        from daily.e2ee import export_local_state_for_vault, merge_remote_state_into_db

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        coding = client.post(
            "/api/habits",
            json={"name": "Coding", "kind": "min", "target": 4, "unit": "blocks", "block_minutes": 30, "tap_step": 0.25, "group_name": "Fokus"},
        ).json()
        self.assertEqual(coding["block_minutes"], 30)
        self.assertEqual(coding["tap_step"], 0.25)
        self.assertEqual(coding["group_name"], "Fokus")
        self.assertIsNone(coding["active_since"])

        # Accidental quick start->stop (< 1 min) must discard without logging any event!
        client.post(f"/api/habits/{coding['id']}/toggle-active", json={"now_at": "2026-11-26T08:55:00"})
        r_short = client.post(
            f"/api/habits/{coding['id']}/toggle-active",
            json={"now_at": "2026-11-26T08:55:25"},
        ).json()
        self.assertFalse(r_short["active"])
        self.assertFalse(r_short["logged"])
        self.assertTrue(r_short["too_short"])

        # Start session at 09:00 -> active_since set
        r_start = client.post(
            f"/api/habits/{coding['id']}/toggle-active",
            json={"now_at": "2026-11-26T09:00:00"},
        ).json()
        self.assertTrue(r_start["active"])
        self.assertEqual(r_start["active_since"], "2026-11-26T09:00:00")

        # Verify E2EE export & merge into second DB preserves block_minutes & active_since!
        vault_state = export_local_state_for_vault(self.db)
        other_db = Path(self.tmp.name) / "phone_mirror.db"
        init_db(other_db)
        merge_remote_state_into_db(vault_state, db_path=other_db)
        mirrored = next(h for h in list_habits(db_path=other_db) if h["id"] == coding["id"])
        self.assertEqual(mirrored["block_minutes"], 30)
        self.assertEqual(mirrored["tap_step"], 0.25)
        self.assertEqual(mirrored["group_name"], "Fokus")
        self.assertEqual(mirrored["active_since"], "2026-11-26T09:00:00")

        # Atomic reorder + cross-group reassignment via POST /api/habits/reorder
        ro = client.post(
            "/api/habits/reorder",
            json={"habit_ids": [coding["id"]], "group_updates": {coding["id"]: "Arbeit"}},
        ).json()
        self.assertEqual(ro["habits"][0]["group_name"], "Arbeit")

        # Stop after 45 min -> 45/30 = 1.5 blocks logged with window_minutes=45
        r_stop = client.post(
            f"/api/habits/{coding['id']}/toggle-active",
            json={"now_at": "2026-11-26T09:45:00"},
        ).json()
        self.assertFalse(r_stop["active"])
        self.assertTrue(r_stop["logged"])
        self.assertEqual(r_stop["amount"], 1.5)
        self.assertEqual(r_stop["elapsed_minutes"], 45)
        self.assertEqual(r_stop["event"]["window_minutes"], 45)

        # Retroactive time-range adjustment via PATCH /api/events/{id} updates window_minutes + amount
        r_patch = client.patch(
            f"/api/events/{r_stop['event']['id']}",
            json={"occurred_at": "2026-11-26T09:30:00", "window_minutes": 30, "amount": 1.0},
        ).json()

        # Overlap guard: manual future Von-Bis (14:00-16:00) + timer running 15:45-17:00
        # must trim the 15-min overlap and log only 16:00-17:00 (+2.0 blocks on 30m block_minutes)
        client.post(
            "/api/events",
            json={
                "habit_id": coding["id"],
                "amount": 4.0,
                "occurred_at": "2026-11-26T16:00:00",
                "window_minutes": 120,
                "source": "manual",
            },
        )
        client.post(f"/api/habits/{coding['id']}/toggle-active", json={"now_at": "2026-11-26T15:45:00"})
        r_trim = client.post(
            f"/api/habits/{coding['id']}/toggle-active",
            json={"now_at": "2026-11-26T17:00:00"},
        ).json()
        self.assertTrue(r_trim["logged"])
        self.assertEqual(r_trim["elapsed_minutes"], 60)
        self.assertEqual(r_trim["trimmed_minutes"], 15)
        self.assertEqual(r_trim["amount"], 2.0)
        self.assertEqual(r_trim["event"]["window_minutes"], 60)
        self.assertEqual(r_trim["event"]["occurred_at"], "2026-11-26T17:00:00")

        # Completely covered timer (14:30-15:00 inside 14:00-16:00) must NOT double-count!
        client.post(f"/api/habits/{coding['id']}/toggle-active", json={"now_at": "2026-11-26T14:30:00"})
        r_cov = client.post(
            f"/api/habits/{coding['id']}/toggle-active",
            json={"now_at": "2026-11-26T15:00:00"},
        ).json()
        self.assertFalse(r_cov["logged"])
        self.assertTrue(r_cov["already_covered"])
        self.assertEqual(r_cov["trimmed_minutes"], 30)
        self.assertEqual(r_patch["window_minutes"], 30)
        self.assertEqual(r_patch["amount"], 1.0)

        # Start again & stop with override_minutes=70 -> 70/30 = 2.333 -> rounds to 2.3 (0.1 precision!)
        client.post(f"/api/habits/{coding['id']}/toggle-active", json={"now_at": "2026-11-26T10:00:00"})
        r_ov = client.post(
            f"/api/habits/{coding['id']}/toggle-active",
            json={"now_at": "2026-11-26T23:55:00", "override_minutes": 70},
        ).json()
        self.assertEqual(r_ov["amount"], 2.3)

        # Start again & cancel -> stops cleanly with zero event logged!
        client.post(f"/api/habits/{coding['id']}/toggle-active", json={"now_at": "2026-11-26T12:00:00"})
        r_can = client.post(f"/api/habits/{coding['id']}/toggle-active", json={"cancel": True}).json()
        self.assertFalse(r_can["active"])
        self.assertFalse(r_can["logged"])

        # Multi-day log range query (/api/log) returns events & snapshots across dates, handles swapped bounds!
        client.post("/api/events", json={"habit_id": coding["id"], "amount": 1, "occurred_at": "2026-11-22T14:00:00", "note": "before"})
        client.post("/api/events", json={"habit_id": coding["id"], "amount": 1, "occurred_at": "2026-11-24T16:00:00", "note": "inside"})
        client.post("/api/snapshots", json={"ratings": {"stimmung": 2}, "occurred_at": "2026-11-25T19:00:00", "note": "rough day"})
        r_log = client.get("/api/log?start=2026-11-26&end=2026-11-24").json()
        self.assertEqual(r_log["start"], "2026-11-24")
        self.assertEqual(r_log["end"], "2026-11-26")
        ev_notes = [e["note"] for e in r_log["events"]]
        self.assertIn("inside", ev_notes)
        self.assertNotIn("before", ev_notes)
        self.assertEqual(len(r_log["snapshots"]), 1)
        self.assertEqual(r_log["snapshots"][0]["note"], "rough day")

        # Fast 7-day matrix paging (/api/matrix?end=...) cleanly computes older weeks
        r_mat = client.get("/api/matrix?end=2026-11-24").json()
        self.assertEqual(r_mat["end"], "2026-11-24")
        self.assertEqual(len(r_mat["dates"]), 7)
        c_row = next(r for r in r_mat["week_matrix"] if r["habit_id"] == coding["id"])
        d24 = next(c for c in c_row["days"] if c["day"] == "2026-11-24")
        self.assertEqual(d24["effective"], 1.0)

        # Multi-modal 24h peak detection: morning (09:00) + evening (20:00) habit yields 2 distinct peaks!
        for d_off in range(4):
            d_s = (date.today() - timedelta(days=d_off)).isoformat()
            client.post("/api/events", json={"habit_id": coding["id"], "amount": 1, "occurred_at": f"{d_s}T09:15:00"})
            client.post("/api/events", json={"habit_id": coding["id"], "amount": 1, "occurred_at": f"{d_s}T20:10:00"})
        an_mp = client.get("/api/analysis").json()
        r_cod = next(r for r in an_mp["rhythms"] if r["habit_id"] == coding["id"])
        self.assertIn(9, r_cod["peak_hours"])
        self.assertIn(20, r_cod["peak_hours"])
        tm_cod = an_mp["ai"]["tomorrow"][coding["id"]]
        self.assertGreaterEqual(len(tm_cod["ai_peaks"]), 2)
        self.assertEqual(len(tm_cod["ai_scopes"]), 24)
        nh = tm_cod["now_hour"]
        self.assertTrue(all(tm_cod["ai_scopes"][h] == "today" for h in range(nh, 24)))
        self.assertTrue(all(tm_cod["ai_scopes"][h] == "tomorrow" for h in range(0, nh)))
        self.assertTrue(all(p["scope"] in {"today", "tomorrow"} for p in tm_cod["ai_peaks"]))

    def test_retroactive_edits_and_deletions_clean_tabpfn_liquid_ode_and_e2ee(self) -> None:
        from daily.db import get_conn, list_events
        from daily.e2ee import export_local_state_for_vault, merge_remote_state_into_db
        from daily.ml import invalidate_ml_caches

        invalidate_ml_caches()
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        sport = client.post(
            "/api/habits",
            json={"name": "Sport", "kind": "min", "target": 1, "block_minutes": 30},
        ).json()
        today_iso = date.today().isoformat()
        ev = client.post(
            "/api/events",
            json={"habit_id": sport["id"], "amount": 1.0, "occurred_at": f"{today_iso}T09:00:00", "window_minutes": 30},
        ).json()
        sn = client.post(
            "/api/snapshots",
            json={"ratings": {"stimmung": 4}, "occurred_at": f"{today_iso}T11:00:00"},
        ).json()

        # Baseline analysis + Liquid ODE habit tick at 09:00
        a1 = client.get("/api/analysis").json()
        st1 = next(c for c in a1["ai"]["state_curves"] if c["id"] == "stimmung")
        self.assertEqual([tk["time"] for tk in st1["h24"]["habit_ticks"]], ["09:00"])

        # 1. Retroactively shift timestamp ONLY (amount unchanged!) -> cache MUST invalidate & ODE tick MUST move to 14:30!
        client.patch(
            f"/api/events/{ev['id']}",
            json={"occurred_at": f"{today_iso}T14:30:00", "window_minutes": 45},
        )
        a2 = client.get("/api/analysis").json()
        st2 = next(c for c in a2["ai"]["state_curves"] if c["id"] == "stimmung")
        self.assertEqual([tk["time"] for tk in st2["h24"]["habit_ticks"]], ["14:30"])

        # Verify E2EE merge propagates updated window_minutes & occurred_at cleanly to a second device
        other_db = Path(self.tmp.name) / "e2ee_edit_target.db"
        init_db(other_db)
        # First sync old state, then edit on primary (after 1s tick) & sync updated state
        merge_remote_state_into_db(export_local_state_for_vault(self.db), db_path=other_db)
        with get_conn(other_db) as conn:
            conn.execute("UPDATE events SET updated_at = '2020-01-01T00:00:00' WHERE client_uuid = ?", (ev["client_uuid"],))
        client.patch(f"/api/events/{ev['id']}", json={"window_minutes": 20, "occurred_at": f"{today_iso}T15:00:00"})
        merge_remote_state_into_db(export_local_state_for_vault(self.db), db_path=other_db)
        ev_other = next(e for e in list_events(day=today_iso, db_path=other_db) if e["client_uuid"] == ev["client_uuid"])
        self.assertEqual(ev_other["window_minutes"], 20)
        self.assertEqual(ev_other["occurred_at"], f"{today_iso}T15:00:00")

        # 2. Delete event AND snapshot -> both disappear completely from Liquid ODE, TabPFN, and synced mirror!
        client.delete(f"/api/events/{ev['id']}")
        client.delete(f"/api/snapshots/{sn['id']}")
        a3 = client.get("/api/analysis").json()
        st3 = next(c for c in a3["ai"]["state_curves"] if c["id"] == "stimmung")
        self.assertEqual(st3["h24"]["habit_ticks"], [])
        self.assertEqual(st3["h24"]["actual"], [])
        self.assertEqual(st3["rated_count"], 0)

        merge_remote_state_into_db(export_local_state_for_vault(self.db), db_path=other_db)
        self.assertEqual(list_events(day=today_iso, db_path=other_db), [])

    def test_rolling_24h_rhythm_respects_left_and_right_censoring(self) -> None:
        from daily.ml import _predict_tomorrow_hourly, get_ml_engine_info

        engine = get_ml_engine_info()["engine"]
        if engine == "none":
            self.skipTest("No ML engine installed")

        today_d = date(2026, 11, 26)
        yest_d = date(2026, 11, 25)
        habits = [
            {"id": "h_eve", "name": "EveningHabit", "kind": "max", "color": "#c85a44"},
            {"id": "h_morn", "name": "MorningHabit", "kind": "neutral", "color": "#368470"},
        ]
        # User started tracking yesterday at 16:00, logged h_eve 5x in the evening and 1x today at 09:00;
        # h_morn only happened today at 08:00. Now it is 12:00!
        events = [
            {"habit_id": "h_eve", "amount": 1.0, "occurred_at": f"{yest_d.isoformat()}T16:20:00"},
            {"habit_id": "h_eve", "amount": 1.0, "occurred_at": f"{yest_d.isoformat()}T18:10:00"},
            {"habit_id": "h_eve", "amount": 1.0, "occurred_at": f"{yest_d.isoformat()}T19:40:00"},
            {"habit_id": "h_eve", "amount": 1.0, "occurred_at": f"{yest_d.isoformat()}T21:15:00"},
            {"habit_id": "h_eve", "amount": 1.0, "occurred_at": f"{yest_d.isoformat()}T23:05:00"},
            {"habit_id": "h_morn", "amount": 1.0, "occurred_at": f"{today_d.isoformat()}T08:10:00"},
            {"habit_id": "h_eve", "amount": 1.0, "occurred_at": f"{today_d.isoformat()}T09:45:00"},
        ]
        out = _predict_tomorrow_hourly(engine, habits, events, today_d, now_hour=12, snapshots=[])

        eve_res = out["h_eve"]
        self.assertEqual(eve_res["now_hour"], 12)
        self.assertEqual(eve_res["ai_scopes"][11], "tomorrow")
        self.assertEqual(eve_res["ai_scopes"][12], "today")
        # Must NOT collapse today's future evening hours to ~0%; must predict strong "today" evening peak!
        today_eve_peaks = [p for p in eve_res["ai_peaks"] if p["scope"] == "today" and 16 <= p["hour"] <= 23]
        self.assertTrue(today_eve_peaks, f"Expected a later-today evening peak, got {eve_res['ai_peaks']}")
        self.assertGreater(max(eve_res["ai_hours"][17:22]), 0.45)

        # Morning-only habit should peak tomorrow morning (not hallucinate an evening peak)
        morn_res = out["h_morn"]
        self.assertTrue(any(p["scope"] == "tomorrow" and 6 <= p["hour"] <= 10 for p in morn_res["ai_peaks"]))

    def test_day_log_full_event_snapshot_and_edge_patch_editing(self) -> None:
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        h1 = client.post("/api/habits", json={"name": "Lesen", "kind": "min", "target": 1}).json()
        h2 = client.post("/api/habits", json={"name": "Sport", "kind": "min", "target": 1}).json()
        h3 = client.post("/api/habits", json={"name": "Fokus", "kind": "min", "target": 2}).json()

        # 1. Event PATCH: switch habit_id, date, time range, amount, and note cleanly
        ev = client.post(
            "/api/events",
            json={"habit_id": h1["id"], "amount": 1.0, "occurred_at": "2026-11-25T10:00:00", "note": "alt"},
        ).json()
        upd_ev = client.patch(
            f"/api/events/{ev['id']}",
            json={
                "habit_id": h2["id"],
                "amount": 1.5,
                "occurred_at": "2026-11-26T11:30:00",
                "window_minutes": 45,
                "note": "neu #fokus",
            },
        )
        self.assertEqual(upd_ev.status_code, 200)
        body = upd_ev.json()
        self.assertEqual(body["habit_id"], h2["id"])
        self.assertEqual(body["habit_name"], "Sport")
        self.assertEqual(body["amount"], 1.5)
        self.assertEqual(body["window_minutes"], 45)
        self.assertEqual(body["occurred_at"], "2026-11-26T11:30:00")
        self.assertEqual(body["note"], "neu #fokus")

        # 2. Snapshot PATCH: edit ratings, causes, note, and occurred_at
        sn = client.post(
            "/api/snapshots",
            json={"ratings": {"stimmung": 3}, "causes": [h1["id"]], "note": "ok", "occurred_at": "2026-11-25T15:00:00"},
        ).json()
        upd_sn = client.patch(
            f"/api/snapshots/{sn['id']}",
            json={
                "ratings": {"stimmung": 5, "stress": 2},
                "causes": [h2["id"]],
                "note": "super #klar",
                "occurred_at": "2026-11-26T12:15:00",
            },
        )
        self.assertEqual(upd_sn.status_code, 200)
        sbody = upd_sn.json()
        self.assertEqual(sbody["ratings"], {"stimmung": 5.0, "stress": 2.0})
        self.assertEqual(sbody["causes"], [h2["id"]])
        self.assertEqual(sbody["note"], "super #klar")
        self.assertEqual(sbody["occurred_at"], "2026-11-26T12:15:00")

        # 3. Edge PATCH: edit weight + target in place (and cleanly merge if colliding with an existing edge)
        e1 = client.post(
            "/api/edges",
            json={"source_id": h1["id"], "target_id": h3["id"], "relation_type": "rollup", "weight": 1.0},
        ).json()
        upd_e = client.patch(
            f"/api/edges/{e1['id']}",
            json={"source_id": h2["id"], "target_id": h3["id"], "relation_type": "rollup", "weight": -0.5, "context_window": "any"},
        )
        self.assertEqual(upd_e.status_code, 200)
        ebody = upd_e.json()
        self.assertEqual(ebody["source_id"], h2["id"])
        self.assertEqual(ebody["weight"], -0.5)
        edges_now = client.get("/api/edges").json()
        self.assertEqual(len(edges_now), 1)
        self.assertEqual(edges_now[0]["source_id"], h2["id"])

    def test_state_dimension_colors_and_e2ee_sync(self) -> None:
        from daily.db import get_conn, init_db, list_state_dimensions
        from daily.e2ee import export_local_state_for_vault, merge_remote_state_into_db

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        # Default dimensions come with calm non-empty hex colors
        dims = client.get("/api/state/dimensions").json()["dimensions"]
        st = next(d for d in dims if d["id"] == "stimmung")
        self.assertEqual(st["color"], "#368470")

        # Update existing axis color & create custom axis with custom color
        upd = client.patch("/api/state/dimensions/stimmung", json={"color": "#4f7a65"})
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(upd.json()["color"], "#4f7a65")

        cust = client.post(
            "/api/state/dimensions",
            json={"name": "Körpergefühl", "low_label": "schwer", "high_label": "leicht", "color": "#8b6f4e"},
        )
        self.assertEqual(cust.status_code, 200)
        self.assertEqual(cust.json()["color"], "#8b6f4e")

        # Analysis state_curves immediately reflects updated axis colors (cache busted!)
        client.post("/api/habits", json={"name": "Spaziergang", "kind": "min", "target": 1})
        client.post("/api/snapshots", json={"ratings": {"stimmung": 4}, "occurred_at": f"{date.today().isoformat()}T10:00:00"})
        an = client.get("/api/analysis").json()
        st_curve = next(c for c in an["ai"]["state_curves"] if c["id"] == "stimmung")
        self.assertEqual(st_curve["color"], "#4f7a65")

        # Reorder state dimensions via API and verify order persists & syncs via E2EE!
        cur_ids = [d["id"] for d in client.get("/api/state/dimensions").json()["dimensions"]]
        cust_id = cust.json()["id"]
        reordered_ids = [cust_id] + [i for i in cur_ids if i != cust_id]
        ro = client.post("/api/state/dimensions/reorder", json={"dim_ids": reordered_ids})
        self.assertEqual(ro.status_code, 200)
        self.assertEqual(ro.json()["dimensions"][0]["id"], cust_id)

        # E2EE vault merge propagates custom axis color & sort_order cleanly to second device
        other_db = Path(self.tmp.name) / "dim_color_target.db"
        init_db(other_db)
        with get_conn(other_db) as conn:
            conn.execute("UPDATE state_dimensions SET updated_at = '2020-01-01T00:00:00'")
        merge_remote_state_into_db(export_local_state_for_vault(self.db), db_path=other_db)
        other_list = list_state_dimensions(db_path=other_db)
        other_dims = {d["id"]: d for d in other_list}
        self.assertEqual(other_dims["stimmung"]["color"], "#4f7a65")
        self.assertEqual(other_dims[cust_id]["color"], "#8b6f4e")
        self.assertEqual(other_list[0]["id"], cust_id)

    def test_mood_groups_seeding_customization_and_e2ee_sync(self) -> None:
        import json

        from daily.db import get_settings, init_db
        from daily.e2ee import export_local_state_for_vault, merge_remote_state_into_db

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        # Fresh DB seeds Alltag + Zyklus example groups (and kraempfe axis) while habits remain 0 presets
        self.assertEqual(client.get("/api/habits").json()["habits"], [])
        s0 = client.get("/api/settings").json()
        groups0 = json.loads(s0["mood_groups"])
        self.assertEqual([g["id"] for g in groups0], ["alltag", "zyklus"])
        self.assertEqual(s0["active_mood_group"], "alltag")
        self.assertNotIn("kraempfe", groups0[0]["dim_ids"])
        self.assertIn("kraempfe", groups0[1]["dim_ids"])

        # User adds a custom group & switches active group via PATCH /api/settings
        custom_groups = groups0 + [{"id": "kreativ", "name": "Kreativ-Phase", "dim_ids": ["stimmung", "antrieb"]}]
        upd = client.patch(
            "/api/settings",
            json={
                "mood_groups": json.dumps(custom_groups, ensure_ascii=False),
                "mood_groups_updated_at": "2099-01-01T00:00:00Z",
                "active_mood_group": "kreativ",
            },
        )
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(upd.json()["active_mood_group"], "kreativ")

        # E2EE vault merge propagates custom mood_groups via LWW to second device
        other_db = Path(self.tmp.name) / "mood_groups_target.db"
        init_db(other_db)
        merge_remote_state_into_db(export_local_state_for_vault(self.db), db_path=other_db)
        other_s = get_settings(db_path=other_db)
        other_groups = json.loads(other_s["mood_groups"])
        self.assertIn("kreativ", [g["id"] for g in other_groups])
        self.assertEqual(other_s["active_mood_group"], "kreativ")

        # Timezone-safe LWW: a newer UTC Z timestamp must still beat an older local naive timestamp (even in CET/UTC+1!)
        from datetime import datetime, timezone
        other_db2 = Path(self.tmp.name) / "mood_groups_tz.db"
        init_db(other_db2)
        remote_tz = export_local_state_for_vault(other_db2)
        remote_tz["settings"]["mood_groups"] = json.dumps([{"id": "alltag", "name": "Alltag", "dim_ids": ["stress", "stimmung"]}])
        remote_tz["settings"]["mood_groups_updated_at"] = datetime.fromtimestamp(
            datetime.now().timestamp() + 120, tz=timezone.utc
        ).strftime("%Y-%m-%dT%H:%M:%SZ")
        merge_remote_state_into_db(remote_tz, db_path=other_db2)
        tz_groups = json.loads(get_settings(db_path=other_db2)["mood_groups"])
        self.assertEqual(tz_groups[0]["dim_ids"], ["stress", "stimmung"])

    def test_today_cadence_signals_for_smart_now_mode(self) -> None:
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        laundry = client.post("/api/habits", json={"name": "Wäsche", "kind": "min", "target": 1, "target_period": "week"}).json()
        rare = client.post("/api/habits", json={"name": "RareEvent", "kind": "neutral"}).json()

        # Laundry every ~5 days (last 4 days ago -> due ratio 0.8 >= 0.72!)
        for d_ago in (14, 9, 4):
            d_iso = (date.today() - timedelta(days=d_ago)).isoformat()
            client.post("/api/events", json={"habit_id": laundry["id"], "amount": 1.0, "occurred_at": f"{d_iso}T14:00:00"})

        # RareEvent every ~100 days (last 5 days ago -> due ratio 0.05 -> cleanly folded as dormant!)
        for d_ago in (105, 5):
            d_iso = (date.today() - timedelta(days=d_ago)).isoformat()
            client.post("/api/events", json={"habit_id": rare["id"], "amount": 1.0, "occurred_at": f"{d_iso}T15:00:00"})

        today_res = client.get(f"/api/today?day={date.today().isoformat()}").json()
        by_id = {h["id"]: h for h in today_res["habits"]}
        self.assertEqual(by_id[laundry["id"]]["median_interval_days"], 5.0)
        self.assertEqual(by_id[laundry["id"]]["days_since_last"], 4)
        self.assertEqual(by_id[rare["id"]]["median_interval_days"], 100.0)
        self.assertEqual(by_id[rare["id"]]["days_since_last"], 5)
        self.assertGreaterEqual(by_id[laundry["id"]]["hour_fit"], 0.0)
        self.assertLessEqual(by_id[laundry["id"]]["hour_fit"], 1.0)

    def test_measure_kind_mean_aggregation_legacy_migration_and_csv(self) -> None:
        import csv
        import io
        import sqlite3

        from daily.db import init_db, list_edges, list_events, list_habits
        from daily.ml import _build_daily_tables

        # 1. Legacy SQLite migration: old CHECK(kind IN ('min', 'max', 'neutral')) rebuilds cleanly & keeps existing rows
        legacy_db = Path(self.tmp.name) / "legacy_measure.db"
        conn = sqlite3.connect(legacy_db)
        conn.executescript(
            """
            CREATE TABLE habits (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                kind TEXT NOT NULL DEFAULT 'neutral' CHECK(kind IN ('min', 'max', 'neutral')),
                target REAL,
                unit TEXT NOT NULL DEFAULT 'x',
                color TEXT NOT NULL DEFAULT '#2563eb',
                nudge_enabled INTEGER NOT NULL DEFAULT 0,
                nudge_lead_min INTEGER NOT NULL DEFAULT 20,
                nudge_alternatives TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            INSERT INTO habits(id, name, kind, created_at) VALUES('kaffee', 'Kaffee', 'max', '2026-01-01T08:00:00');
            """
        )
        conn.commit()
        conn.close()

        init_db(legacy_db)
        app = create_app(db_path=legacy_db, enable_nudge_loop=False)
        client = TestClient(app)
        # Existing row intact!
        existing_ids = [h["id"] for h in client.get("/api/habits").json()["habits"]]
        self.assertIn("kaffee", existing_ids)

        # 2. Create Messwert (kind='measure', unit='°C') and log two readings on the same day
        temp = client.post(
            "/api/habits",
            json={"name": "Basaltemperatur", "kind": "measure", "unit": "°C"},
        ).json()
        self.assertEqual(temp["kind"], "measure")
        self.assertEqual(temp["unit"], "°C")

        today_iso = date.today().isoformat()
        yest_iso = (date.today() - timedelta(days=1)).isoformat()
        # Yesterday: only coffee (temperature unmeasured -> must be NaN/empty in CSV, not 0!)
        client.post("/api/events", json={"habit_id": "kaffee", "amount": 1, "occurred_at": f"{yest_iso}T09:00:00"})
        # Today: two temperature readings 36.4 and 36.7 -> mean 36.55 (NEVER 73.1!)
        client.post("/api/events", json={"habit_id": temp["id"], "amount": 36.4, "occurred_at": f"{today_iso}T07:00:00", "source": "manual"})
        client.post("/api/events", json={"habit_id": temp["id"], "amount": 36.7, "occurred_at": f"{today_iso}T07:30:00", "source": "manual"})

        today_res = client.get(f"/api/today?day={today_iso}").json()
        t_card = next(h for h in today_res["habits"] if h["id"] == temp["id"])
        self.assertAlmostEqual(t_card["direct"], 36.55, places=2)
        self.assertAlmostEqual(t_card["effective"], 36.55, places=2)
        self.assertEqual(t_card["event_count"], 2)
        self.assertAlmostEqual(t_card["last_value"], 36.7, places=2)
        self.assertEqual(t_card["status"], "neutral")

        # 3. 7-day Matrix & Analysis board both use daily mean (36.55)
        mat = client.get(f"/api/matrix?end={today_iso}&days=7").json()
        t_row = next(r for r in mat["week_matrix"] if r["habit_id"] == temp["id"])
        self.assertAlmostEqual(t_row["days"][-1]["effective"], 36.55, places=2)
        self.assertEqual(t_row["days"][-2]["effective"], 0.0)

        an = client.get("/api/analysis?days=30&fast=1").json()
        t_an_row = next(r for r in an["week_matrix"] if r["habit_id"] == temp["id"])
        self.assertAlmostEqual(t_an_row["days"][-1]["effective"], 36.55, places=2)

        # 4. TabPFN ML daily table uses mean (36.55), NOT sum (73.1)
        _days, _dir, ml_eff, _wins = _build_daily_tables(
            list_habits(include_archived=True, db_path=legacy_db),
            list_edges(db_path=legacy_db),
            list_events(db_path=legacy_db),
        )
        self.assertAlmostEqual(ml_eff[today_iso][temp["id"]], 36.55, places=2)

        # 5. CSV export writes empty string (true missing/NaN) on unmeasured yesterday and 36.55 on today
        csv_text = client.get("/api/export/features.csv").text
        rows = list(csv.DictReader(io.StringIO(csv_text)))
        by_date = {r["date"]: r for r in rows}
        self.assertEqual(by_date[yest_iso][f"{temp['id']}__effective"], "")
        self.assertAlmostEqual(float(by_date[today_iso][f"{temp['id']}__effective"]), 36.55, places=2)

    def test_custom_axis_scale_max_rescaling_and_e2ee_sync(self) -> None:
        from daily.db import init_db, list_state_dimensions
        from daily.e2ee import export_local_state_for_vault, merge_remote_state_into_db

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        # 1. Create custom 1-6 (forced-choice, no midpoint) axis & log value 6 (previously rejected > 5.0!)
        fc = client.post(
            "/api/state/dimensions",
            json={"name": "Klarheit", "low_label": "neblig", "high_label": "kristallklar", "scale_max": 6},
        ).json()
        self.assertEqual(fc["scale_max"], 6)
        today_iso = date.today().isoformat()
        sn1 = client.post(
            "/api/snapshots",
            json={"ratings": {fc["id"]: 6, "stimmung": 3}, "occurred_at": f"{today_iso}T09:00:00"},
        ).json()
        sn2 = client.post(
            "/api/snapshots",
            json={"ratings": {fc["id"]: 1, "stimmung": 5}, "occurred_at": f"{today_iso}T15:00:00"},
        ).json()
        self.assertEqual(sn1["ratings"][fc["id"]], 6.0)
        self.assertEqual(sn2["ratings"][fc["id"]], 1.0)

        # 2. Rescale 'stimmung' from 1-5 -> 1-7: midpoint 3/5 -> 4/7, max 5/5 -> 7/7!
        upd7 = client.patch("/api/state/dimensions/stimmung", json={"scale_max": 7}).json()
        self.assertEqual(upd7["scale_max"], 7)
        self.assertEqual(upd7["rescaled_snapshots"], 2)
        snaps_after_7 = {s["id"]: s["ratings"]["stimmung"] for s in client.get(f"/api/today?day={today_iso}").json()["snapshots"]}
        self.assertAlmostEqual(snaps_after_7[sn1["id"]], 4.0, places=2)
        self.assertAlmostEqual(snaps_after_7[sn2["id"]], 7.0, places=2)

        # 3. Rescale back 1-7 -> 1-5: lossless round-trip back to 3.0 & 5.0!
        upd5 = client.patch("/api/state/dimensions/stimmung", json={"scale_max": 5}).json()
        self.assertEqual(upd5["scale_max"], 5)
        snaps_after_5 = {s["id"]: s["ratings"]["stimmung"] for s in client.get(f"/api/today?day={today_iso}").json()["snapshots"]}
        self.assertAlmostEqual(snaps_after_5[sn1["id"]], 3.0, places=2)
        self.assertAlmostEqual(snaps_after_5[sn2["id"]], 5.0, places=2)

        # 4. Analysis returns exact scale_max=6 and does NOT clamp 6.0 down to 5.0!
        client.post("/api/habits", json={"name": "Spaziergang", "kind": "min", "target": 1})
        an = client.get("/api/analysis?days=30").json()
        fc_curve = next(c for c in an["ai"]["state_curves"] if c["id"] == fc["id"])
        self.assertEqual(fc_curve["scale_max"], 6)
        self.assertEqual(max(pt["v"] for pt in fc_curve["timeline"]["actual"]), 6.0)

        # 5. E2EE merge propagates custom scale_max & snapshot scales cleanly to second device
        other_db = Path(self.tmp.name) / "scale_sync_target.db"
        init_db(other_db)
        merge_remote_state_into_db(export_local_state_for_vault(self.db), db_path=other_db)
        other_dims = {d["id"]: d for d in list_state_dimensions(db_path=other_db)}
        self.assertEqual(other_dims[fc["id"]]["scale_max"], 6)

        # 6. Idempotent double-conversion armor: even if a stale peer reverted scale_max to 5
        # while snapshots already carry scales={'stimmung': 7}, setting scale_max=7 MUST NOT double-convert!
        client.patch("/api/state/dimensions/stimmung", json={"scale_max": 7})
        sn_7 = {s["id"]: s for s in client.get(f"/api/today?day={today_iso}").json()["snapshots"]}
        self.assertAlmostEqual(sn_7[sn1["id"]]["ratings"]["stimmung"], 4.0, places=2)
        self.assertEqual(sn_7[sn1["id"]]["scales"]["stimmung"], 7)
        from daily.db import get_conn
        with get_conn(self.db) as conn:
            conn.execute("UPDATE state_dimensions SET scale_max = 5 WHERE id = 'stimmung'")
        res_retry = client.patch("/api/state/dimensions/stimmung", json={"scale_max": 7}).json()
        self.assertEqual(res_retry.get("rescaled_snapshots", 0), 0)
        sn_after_retry = {s["id"]: s["ratings"]["stimmung"] for s in client.get(f"/api/today?day={today_iso}").json()["snapshots"]}
        self.assertAlmostEqual(sn_after_retry[sn1["id"]], 4.0, places=2)
        self.assertAlmostEqual(sn_after_retry[sn2["id"]], 7.0, places=2)

    def test_habit_coupled_tasks_blocking_nudges_and_e2ee(self) -> None:
        from unittest.mock import patch
        from daily.nudges import NudgeScheduler, resolve_notification_options

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        office = client.post("/api/habits", json={"name": "Office", "kind": "min", "target": 1}).json()
        # Create prerequisite + blocked parent (e.g. Screenshots -> Prototype Fund) + due task
        shots = client.post("/api/tasks", json={"title": "Screenshots machen", "habit_id": office["id"], "priority": 1}).json()
        due_soon = (date.today() + timedelta(days=2)).isoformat()
        fund = client.post(
            "/api/tasks",
            json={
                "title": "Prototype Fund Antrag einreichen",
                "habit_id": office["id"],
                "due_date": due_soon,
                "blocked_by_task_id": shots["id"],
            },
        ).json()
        self.assertTrue(fund["is_blocked"])
        self.assertEqual(fund["blocker_title"], "Screenshots machen")

        # Cycle protection: Screenshots cannot wait on Prototype Fund!
        cyc = client.patch(f"/api/tasks/{shots['id']}", json={"blocked_by_task_id": fund["id"]})
        self.assertEqual(cyc.status_code, 400)

        # Notification options BEFORE completing prerequisite: surfaces unblocked Screenshots, NEVER blocked Prototype Fund!
        open_before = client.get("/api/tasks?include_done=false").json()["tasks"]
        opts_before = resolve_notification_options(office, [office], [], {}, tasks=open_before, task_nudges_enabled=True)
        self.assertIn("Screenshots machen", opts_before)
        self.assertNotIn("Prototype Fund Antrag einreichen", opts_before)

        # Complete prerequisite -> auto-logs Office +1 AND unlocks Prototype Fund!
        comp = client.post(f"/api/tasks/{shots['id']}/complete", json={"log_habit": True}).json()
        self.assertIsNotNone(comp["event"])
        self.assertEqual(comp["event"]["habit_id"], office["id"])
        self.assertEqual(comp["event"]["note"], "Screenshots machen")
        self.assertEqual([u["id"] for u in comp["unlocked"]], [fund["id"]])

        summary = client.get(f"/api/today?day={date.today().isoformat()}").json()
        office_card = next(h for h in summary["habits"] if h["id"] == office["id"])
        self.assertEqual(office_card["direct"], 1.0)

        # Notification options AFTER unlocking: Prototype Fund now surfaces cleanly!
        open_after = client.get("/api/tasks?include_done=false").json()["tasks"]
        opts_after = resolve_notification_options(office, [office], [], {}, tasks=open_after, task_nudges_enabled=True)
        self.assertIn("Prototype Fund Antrag einreichen", opts_after)
        self.assertNotIn("Screenshots machen", opts_after)

        # Calm deadline nudge fires once for unblocked due_soon task when task_nudges_enabled=1, silent when 0!
        sched = NudgeScheduler(db_path=self.db, port=8090)
        noon = datetime.combine(date.today(), datetime.min.time()).replace(hour=12, minute=0)
        with patch("daily.nudges.send_desktop_notification", return_value=True):
            fired = sched.evaluate_once(now=noon)
        self.assertTrue(any(f["type"] == "task_due" and f["task_id"] == fund["id"] for f in fired))

        # Toggle task_nudges_enabled=0 in Setup -> no deadline pings & no task options!
        client.patch("/api/settings", json={"task_nudges_enabled": 0})
        sched2 = NudgeScheduler(db_path=self.db, port=8090)
        with patch("daily.nudges.send_desktop_notification", return_value=True):
            fired_off = sched2.evaluate_once(now=noon)
        self.assertFalse(any(f["type"] == "task_due" for f in fired_off))

        # E2EE round-trip: tasks + blocked_by_task_id + task_nudges_enabled sync cleanly to another device
        from daily.db import get_settings, list_tasks as db_list_tasks
        from daily.e2ee import export_local_state_for_vault, merge_remote_state_into_db
        other_db = Path(self.tmp.name) / "tasks_sync_target.db"
        init_db(other_db)
        merge_remote_state_into_db(export_local_state_for_vault(self.db), db_path=other_db)
        synced_tasks = {t["id"]: t for t in db_list_tasks(include_done=True, db_path=other_db)}
        self.assertIn(shots["id"], synced_tasks)
        self.assertIn(fund["id"], synced_tasks)
        self.assertIsNotNone(synced_tasks[shots["id"]]["done_at"])
        self.assertEqual(synced_tasks[fund["id"]]["blocked_by_task_id"], shots["id"])
        self.assertFalse(synced_tasks[fund["id"]]["is_blocked"])
        self.assertEqual(get_settings(other_db).get("task_nudges_enabled"), "0")

    def test_rolling_7d_and_30d_windows_prevent_monday_loophole(self) -> None:
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        # Rolling 7-day max limit (e.g. max 2 in last 7 days)
        lim = client.post(
            "/api/habits",
            json={"name": "Abend-Limit", "kind": "max", "target": 2, "target_period": "week"},
        ).json()
        # Log 1 eight days ago (falls out), 2 on Sunday 2026-11-29, and 1 on Monday 2026-11-30
        client.post("/api/events", json={"habit_id": lim["id"], "amount": 1, "occurred_at": "2026-11-22T20:00:00"})
        client.post("/api/events", json={"habit_id": lim["id"], "amount": 2, "occurred_at": "2026-11-29T20:00:00"})
        client.post("/api/events", json={"habit_id": lim["id"], "amount": 1, "occurred_at": "2026-11-30T10:00:00"})

        # Monday 2026-11-30 sees rolling window 2026-11-24..2026-11-30 = 3 (no Monday reset loophole; Nov 22 excluded!)
        t_mon = client.get("/api/today?day=2026-11-30").json()
        card_mon = next(h for h in t_mon["habits"] if h["id"] == lim["id"])
        self.assertEqual(card_mon["period_effective"], 3.0)
        self.assertEqual(card_mon["status"], "exceeded")

        # 7 days later (2026-12-06): Nov 29 drops out, only Nov 30 (1) remains -> within_limit!
        t_next = client.get("/api/today?day=2026-12-06").json()
        card_next = next(h for h in t_next["habits"] if h["id"] == lim["id"])
        self.assertEqual(card_next["period_effective"], 1.0)
        self.assertEqual(card_next["status"], "within_limit")

    def test_rolling_24h_period_across_midnight_and_history_fallback(self) -> None:
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        # Create 24h max limit, 24h min goal ("Duschen"), and a child habit routing +1 into Duschen
        lim = client.post(
            "/api/habits",
            json={"name": "Pause-Limit", "kind": "max", "target": 1, "target_period": "24h"},
        ).json()
        shower = client.post(
            "/api/habits",
            json={"name": "Duschen", "kind": "min", "target": 1, "target_period": "24h"},
        ).json()
        cold = client.post(
            "/api/habits",
            json={"name": "Kalt duschen", "kind": "neutral"},
        ).json()
        self.assertEqual(lim["target_period"], "24h")
        self.assertEqual(shower["target_period"], "24h")
        client.post(
            "/api/edges",
            json={"source_id": cold["id"], "target_id": shower["id"], "relation_type": "rollup", "weight": 1.0},
        )

        # Patch existing habit to/from 24h works cleanly
        patched = client.patch(f"/api/habits/{lim['id']}", json={"target_period": "day"}).json()
        self.assertEqual(patched["target_period"], "day")
        patched2 = client.patch(f"/api/habits/{lim['id']}", json={"target_period": "24h"}).json()
        self.assertEqual(patched2["target_period"], "24h")

        # Late evening events before midnight on 2026-11-30
        client.post("/api/events", json={"habit_id": lim["id"], "amount": 1, "occurred_at": "2026-11-30T23:30:00"})
        client.post("/api/events", json={"habit_id": cold["id"], "amount": 1, "occurred_at": "2026-11-30T23:15:00"})

        # At 00:15 right after midnight on 2026-12-01:
        # - Pause-Limit still sees yesterday's 23:30 event (period_effective=1.0, effective=0.0, warning at 100% of max=1)
        # - Duschen still sees routed 23:15 event -> status='met' (stays out of Fokus!)
        s_after_mid = compute_day_summary(
            day="2026-12-01",
            db_path=self.db,
            now_dt=datetime(2026, 12, 1, 0, 15, 0),
        )
        c_lim = next(h for h in s_after_mid["habits"] if h["id"] == lim["id"])
        c_shw = next(h for h in s_after_mid["habits"] if h["id"] == shower["id"])
        self.assertEqual(c_lim["effective"], 0.0)
        self.assertEqual(c_lim["period_effective"], 1.0)
        self.assertEqual(c_lim["status"], "warning")
        self.assertEqual(c_shw["effective"], 0.0)
        self.assertEqual(c_shw["period_effective"], 1.0)
        self.assertEqual(c_shw["status"], "met")

        # Logging Pause-Limit again at 00:20 immediately exceeds the 24h limit (no midnight loophole!)
        client.post("/api/events", json={"habit_id": lim["id"], "amount": 1, "occurred_at": "2026-12-01T00:20:00"})
        s_cheat = compute_day_summary(
            day="2026-12-01",
            db_path=self.db,
            now_dt=datetime(2026, 12, 1, 0, 25, 0),
        )
        c_lim2 = next(h for h in s_cheat["habits"] if h["id"] == lim["id"])
        self.assertEqual(c_lim2["effective"], 1.0)
        self.assertEqual(c_lim2["period_effective"], 2.0)
        self.assertEqual(c_lim2["status"], "exceeded")

        # At 23:35 next evening (2026-12-01): both 23:15 & 23:30 from Nov 30 have rolled out!
        s_later = compute_day_summary(
            day="2026-12-01",
            db_path=self.db,
            now_dt=datetime(2026, 12, 1, 23, 35, 0),
        )
        c_lim3 = next(h for h in s_later["habits"] if h["id"] == lim["id"])
        c_shw3 = next(h for h in s_later["habits"] if h["id"] == shower["id"])
        self.assertEqual(c_lim3["period_effective"], 1.0)
        self.assertEqual(c_lim3["status"], "warning")
        self.assertEqual(c_shw3["period_effective"], 0.0)
        self.assertEqual(c_shw3["status"], "pending")

        # Browsing a past historical day (day != today) falls back cleanly to that calendar day's 24h
        s_hist = compute_day_summary(
            day="2026-11-30",
            db_path=self.db,
            now_dt=datetime(2026, 12, 2, 12, 0, 0),
        )
        c_lim_hist = next(h for h in s_hist["habits"] if h["id"] == lim["id"])
        self.assertEqual(c_lim_hist["effective"], 1.0)
        self.assertEqual(c_lim_hist["period_effective"], 1.0)

    def test_edge_delete_and_retarget_tombstones_survive_e2ee_sync(self) -> None:
        from daily.db import get_conn, list_edges
        from daily.e2ee import export_local_state_for_vault, merge_remote_state_into_db

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        a = client.post("/api/habits", json={"name": "Laufen", "kind": "neutral"}).json()
        b = client.post("/api/habits", json={"name": "Sport", "kind": "min", "target": 1}).json()
        c = client.post("/api/habits", json={"name": "Gesundheit", "kind": "min", "target": 1}).json()
        e1 = client.post(
            "/api/edges",
            json={"source_id": a["id"], "target_id": b["id"], "relation_type": "rollup", "weight": 1.0},
        ).json()
        e2 = client.post(
            "/api/edges",
            json={"source_id": a["id"], "target_id": c["id"], "relation_type": "rollup", "weight": 0.5},
        ).json()

        # Backdate initial edges so subsequent mutations have strictly newer timestamps
        with get_conn(self.db) as conn:
            conn.execute("UPDATE habit_edges SET created_at = '2026-11-30T10:00:00', updated_at = '2026-11-30T10:00:00'")

        # Snapshot older vault (simulating remote Gist / second device BEFORE delete & retarget)
        stale_remote = export_local_state_for_vault(self.db)
        peer_db = Path(self.tmp.name) / "peer_edges.db"
        init_db(peer_db)
        merge_remote_state_into_db(stale_remote, db_path=peer_db)
        self.assertEqual(len(list_edges(db_path=peer_db)), 2)

        # 1. Delete e2 (Laufen -> Gesundheit) and sync against stale_remote -> must NOT resurrect!
        del_res = client.delete(f"/api/edges/{e2['id']}")
        self.assertEqual(del_res.status_code, 200)
        merge_remote_state_into_db(stale_remote, db_path=self.db)
        live_after_del = list_edges(db_path=self.db)
        self.assertEqual([(e["source_id"], e["target_id"]) for e in live_after_del], [(a["id"], b["id"])])

        # 2. Edit e1 to retarget from Sport -> Gesundheit (revives Gesundheit target & tombstones Sport target!)
        upd = client.patch(
            f"/api/edges/{e1['id']}",
            json={"source_id": a["id"], "target_id": c["id"], "relation_type": "rollup", "weight": 2.0},
        )
        self.assertEqual(upd.status_code, 200)
        # Merge stale_remote again -> old Laufen->Sport must stay dead, Laufen->Gesundheit stays weight 2.0!
        merge_remote_state_into_db(stale_remote, db_path=self.db)
        live_after_retarget = list_edges(db_path=self.db)
        self.assertEqual(
            [(e["source_id"], e["target_id"], e["weight"]) for e in live_after_retarget],
            [(a["id"], c["id"], 2.0)],
        )

        # 3. Propagate updated vault to peer_db -> peer drops Laufen->Sport and updates Laufen->Gesundheit=2.0
        fresh_vault = export_local_state_for_vault(self.db)
        merge_remote_state_into_db(fresh_vault, db_path=peer_db)
        peer_live = list_edges(db_path=peer_db)
        self.assertEqual(
            [(e["source_id"], e["target_id"], e["weight"]) for e in peer_live],
            [(a["id"], c["id"], 2.0)],
        )

        # 4. Re-creating previously tombstoned Laufen->Sport revives it cleanly
        with get_conn(self.db) as conn:
            conn.execute("UPDATE habit_edges SET updated_at = '2026-11-30T11:00:00'")
        revived = client.post(
            "/api/edges",
            json={"source_id": a["id"], "target_id": b["id"], "relation_type": "rollup", "weight": 1.5},
        )
        self.assertEqual(revived.status_code, 200)
        self.assertEqual(len(list_edges(db_path=self.db)), 2)

    def test_multi_window_targets_bottleneck_evaluation_and_e2ee_sync(self) -> None:
        from datetime import datetime
        from daily.analytics import compute_day_summary
        from daily.db import get_conn, list_habits
        from daily.e2ee import export_local_state_for_vault, merge_remote_state_into_db

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        # 1. Create a max habit with BOTH rolling 24h (<= 3) AND rolling 7d (<= 18) limits
        lim = client.post(
            "/api/habits",
            json={
                "name": "Joints",
                "kind": "max",
                "targets": {"24h": 3, "week": 18},
            },
        ).json()
        self.assertEqual(lim["targets"], {"24h": 3.0, "week": 18.0})
        # Legacy fields stay synced to the shortest active window
        self.assertEqual(lim["target"], 3.0)
        self.assertEqual(lim["target_period"], "24h")

        # 2. Create a min habit with BOTH daily (>= 1) AND rolling 7d (>= 5) targets
        sport = client.post(
            "/api/habits",
            json={
                "name": "Training",
                "kind": "min",
                "targets": {"day": 1, "week": 5},
            },
        ).json()
        self.assertEqual(sport["targets"], {"day": 1.0, "week": 5.0})
        self.assertEqual(sport["target"], 1.0)
        self.assertEqual(sport["target_period"], "day")

        # Case A (max): 2 in last 24h (66.7%), 10 in last 7d (55.6%) -> within_limit, bottleneck = 24h
        for d_iso, amt in [
            ("2026-12-01", 3),
            ("2026-12-02", 3),
            ("2026-12-03", 2),
            ("2026-12-06", 2),
        ]:
            client.post("/api/events", json={"habit_id": lim["id"], "amount": amt, "occurred_at": f"{d_iso}T14:00:00"})

        s1 = compute_day_summary(day="2026-12-06", db_path=self.db, now_dt=datetime(2026, 12, 6, 18, 0, 0))
        c1 = next(h for h in s1["habits"] if h["id"] == lim["id"])
        self.assertEqual(c1["status"], "within_limit")
        self.assertEqual(c1["active_target_period"], "24h")
        self.assertEqual(c1["active_target"], 3.0)
        self.assertEqual(c1["period_effective"], 2.0)
        self.assertEqual(c1["period_effectives"], {"24h": 2.0, "week": 10.0})

        # Case B (max): Add 6 earlier in the week -> 24h = 2/3 (66.7% ok), 7d = 16/18 (88.9% warning!) -> bottleneck switches to week!
        client.post("/api/events", json={"habit_id": lim["id"], "amount": 3, "occurred_at": "2026-12-04T15:00:00"})
        client.post("/api/events", json={"habit_id": lim["id"], "amount": 3, "occurred_at": "2026-12-05T10:00:00"})
        s2 = compute_day_summary(day="2026-12-06", db_path=self.db, now_dt=datetime(2026, 12, 6, 18, 0, 0))
        c2 = next(h for h in s2["habits"] if h["id"] == lim["id"])
        self.assertEqual(c2["status"], "warning")
        self.assertEqual(c2["active_target_period"], "week")
        self.assertEqual(c2["active_target"], 18.0)
        self.assertEqual(c2["period_effective"], 16.0)
        self.assertEqual(c2["window_statuses"], {"24h": "within_limit", "week": "warning"})

        # Case C (max): Push 7d over 18 (19/18) while 24h stays 2/3 -> exceeded, bottleneck = week!
        client.post("/api/events", json={"habit_id": lim["id"], "amount": 3, "occurred_at": "2026-12-04T20:00:00"})
        s3 = compute_day_summary(day="2026-12-06", db_path=self.db, now_dt=datetime(2026, 12, 6, 18, 0, 0))
        c3 = next(h for h in s3["habits"] if h["id"] == lim["id"])
        self.assertEqual(c3["status"], "exceeded")
        self.assertEqual(c3["active_target_period"], "week")
        self.assertEqual(c3["period_effective"], 19.0)

        # Case D (max): New habit where 24h is exceeded (4/3) while 7d is fine (10/18) -> exceeded, bottleneck = 24h!
        lim2 = client.post(
            "/api/habits",
            json={"name": "Kaffee", "kind": "max", "targets": {"24h": 3, "week": 18}},
        ).json()
        client.post("/api/events", json={"habit_id": lim2["id"], "amount": 6, "occurred_at": "2026-12-02T10:00:00"})
        client.post("/api/events", json={"habit_id": lim2["id"], "amount": 4, "occurred_at": "2026-12-06T12:00:00"})
        s4 = compute_day_summary(day="2026-12-06", db_path=self.db, now_dt=datetime(2026, 12, 6, 18, 0, 0))
        c4 = next(h for h in s4["habits"] if h["id"] == lim2["id"])
        self.assertEqual(c4["status"], "exceeded")
        self.assertEqual(c4["active_target_period"], "24h")
        self.assertEqual(c4["period_effective"], 4.0)

        # Case E (min): day=0/1 & week=2/5 -> in_progress (active=day); then log 1 today -> day met, week=3/5 -> shifts to week!
        client.post("/api/events", json={"habit_id": sport["id"], "amount": 2, "occurred_at": "2026-12-04T10:00:00"})
        sm1 = compute_day_summary(day="2026-12-06", db_path=self.db, now_dt=datetime(2026, 12, 6, 18, 0, 0))
        cs1 = next(h for h in sm1["habits"] if h["id"] == sport["id"])
        self.assertEqual(cs1["status"], "in_progress")
        self.assertEqual(cs1["active_target_period"], "day")
        self.assertEqual(cs1["period_effective"], 0.0)

        client.post("/api/events", json={"habit_id": sport["id"], "amount": 1, "occurred_at": "2026-12-06T11:00:00"})
        sm2 = compute_day_summary(day="2026-12-06", db_path=self.db, now_dt=datetime(2026, 12, 6, 18, 0, 0))
        cs2 = next(h for h in sm2["habits"] if h["id"] == sport["id"])
        self.assertEqual(cs2["status"], "in_progress")
        self.assertEqual(cs2["active_target_period"], "week")
        self.assertEqual(cs2["active_target"], 5.0)
        self.assertEqual(cs2["period_effective"], 3.0)
        self.assertEqual(cs2["window_statuses"], {"day": "met", "week": "in_progress"})

        # Add 2 more -> day=3/1 (met) & week=5/5 (met) -> overall met!
        client.post("/api/events", json={"habit_id": sport["id"], "amount": 2, "occurred_at": "2026-12-06T16:00:00"})
        sm3 = compute_day_summary(day="2026-12-06", db_path=self.db, now_dt=datetime(2026, 12, 6, 18, 0, 0))
        cs3 = next(h for h in sm3["habits"] if h["id"] == sport["id"])
        self.assertEqual(cs3["status"], "met")
        self.assertEqual(cs3["active_target_period"], "day")

        # E2EE sync preserves multi-window targets cleanly across devices (INSERT & LWW UPDATE)
        peer_db = Path(self.tmp.name) / "peer_multi_targets.db"
        init_db(peer_db)
        merge_remote_state_into_db(export_local_state_for_vault(self.db), db_path=peer_db)
        peer_h = {h["id"]: h for h in list_habits(db_path=peer_db)}
        self.assertEqual(peer_h[lim["id"]]["targets"], {"24h": 3.0, "week": 18.0})
        self.assertEqual(peer_h[sport["id"]]["targets"], {"day": 1.0, "week": 5.0})

        # PATCH multi-window targets -> add month limit & propagate via E2EE LWW
        with get_conn(peer_db) as conn:
            conn.execute("UPDATE habits SET updated_at = '2020-01-01T00:00:00' WHERE id = ?", (lim["id"],))
        upd = client.patch(f"/api/habits/{lim['id']}", json={"targets": {"24h": 2, "week": 14, "month": 50}}).json()
        self.assertEqual(upd["targets"], {"24h": 2.0, "week": 14.0, "month": 50.0})
        self.assertEqual(upd["target"], 2.0)
        merge_remote_state_into_db(export_local_state_for_vault(self.db), db_path=peer_db)
        peer_lim = next(h for h in list_habits(db_path=peer_db) if h["id"] == lim["id"])
        self.assertEqual(peer_lim["targets"], {"24h": 2.0, "week": 14.0, "month": 50.0})

        # Clearing targets via clear_target=True resets both targets and legacy target
        cleared = client.patch(f"/api/habits/{lim['id']}", json={"clear_target": True}).json()
        self.assertEqual(cleared["targets"], {})
        self.assertIsNone(cleared["target"])

    def test_empirical_habit_affinities_followup_together_and_no_daily_spam(self) -> None:
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        tee = client.post("/api/habits", json={"name": "Tee", "kind": "neutral"}).json()
        walk = client.post("/api/habits", json={"name": "Spaziergang", "kind": "neutral"}).json()
        water = client.post("/api/habits", json={"name": "Wasser", "kind": "neutral"}).json()
        cook = client.post("/api/habits", json={"name": "Kochen", "kind": "neutral"}).json()
        dishes = client.post("/api/habits", json={"name": "Abspülen", "kind": "neutral"}).json()

        # 12 observed days (2026-11-25 .. 2026-12-06):
        # - Wasser happens 5x EVERY day (universal baseline -> must NOT spam affinities!)
        # - Tee on 5 days; Spaziergang follows 45 min after Tee on 4 of those 5 days -> strong 'after' affinity!
        # - Kochen & Abspülen happen together on 4 days (6 hours apart, no 3h follow-up) -> strong 'together' affinity!
        base_d = date(2026, 11, 25)
        for i in range(12):
            d_iso = (base_d + timedelta(days=i)).isoformat()
            for hr in (8, 11, 14, 17, 20):
                client.post("/api/events", json={"habit_id": water["id"], "amount": 1, "occurred_at": f"{d_iso}T{hr:02d}:00:00"})
            if i in (0, 2, 4, 6, 8):
                client.post("/api/events", json={"habit_id": tee["id"], "amount": 1, "occurred_at": f"{d_iso}T15:00:00"})
                if i != 8:
                    client.post("/api/events", json={"habit_id": walk["id"], "amount": 1, "occurred_at": f"{d_iso}T15:45:00"})
            if i in (1, 3, 5, 7):
                client.post("/api/events", json={"habit_id": cook["id"], "amount": 1, "occurred_at": f"{d_iso}T12:00:00"})
                client.post("/api/events", json={"habit_id": dishes["id"], "amount": 1, "occurred_at": f"{d_iso}T19:00:00"})

        summary = compute_day_summary(day="2026-12-06", db_path=self.db, now_dt=datetime(2026, 12, 6, 18, 0, 0))
        aff = summary["affinities"]

        tee_matches = aff.get(tee["id"], [])
        self.assertTrue(any(m["id"] == walk["id"] and m["kind"] == "after" for m in tee_matches))
        self.assertFalse(any(m["id"] == water["id"] for m in tee_matches))

        cook_matches = aff.get(cook["id"], [])
        self.assertTrue(any(m["id"] == dishes["id"] and m["kind"] == "together" for m in cook_matches))
        self.assertFalse(any(m["id"] == water["id"] for m in cook_matches))

    def test_ai_routing_preserves_definitional_rollups(self) -> None:
        from daily.ml import compute_ai_routing_edges
        from daily.db import list_habits, list_edges, list_events

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        hygiene = client.post("/api/habits", json={"name": "Hygiene", "kind": "min", "target": 2, "group_name": "Körper"}).json()
        duschen = client.post("/api/habits", json={"name": "Duschen", "kind": "min", "group_name": "Körper"}).json()
        tee = client.post("/api/habits", json={"name": "Tee", "kind": "neutral"}).json()
        coding = client.post("/api/habits", json={"name": "Coding", "kind": "neutral"}).json()

        # Manual definitional rollup: Duschen +1 -> Hygiene
        client.post("/api/edges", json={
            "source_id": duschen["id"],
            "target_id": hygiene["id"],
            "relation_type": "rollup",
            "weight": 1.0,
            "context_window": "any",
        })

        base_d = date(2026, 11, 15)
        for i in range(10):
            d_iso = (base_d + timedelta(days=i)).isoformat()
            # On 5 days user logs Duschen (never double-taps Hygiene!)
            if i % 2 == 0:
                client.post("/api/events", json={"habit_id": duschen["id"], "amount": 1, "occurred_at": f"{d_iso}T09:00:00"})
                client.post("/api/events", json={"habit_id": tee["id"], "amount": 1, "occurred_at": f"{d_iso}T10:00:00"})
                client.post("/api/events", json={"habit_id": coding["id"], "amount": 2, "occurred_at": f"{d_iso}T11:00:00"})
            # On 2 non-Duschen days user directly taps Hygiene once (making std(y_direct) > 0.05!)
            if i in (1, 3):
                client.post("/api/events", json={"habit_id": hygiene["id"], "amount": 1, "occurred_at": f"{d_iso}T18:00:00"})

        habits = list_habits(include_archived=False, db_path=self.db)
        edges = list_edges(db_path=self.db)
        all_ev = list_events(days_back=60, db_path=self.db)
        ai_edges = compute_ai_routing_edges(habits, edges, all_ev, [])

        # Definitional rollup Duschen -> Hygiene MUST remain 1.0 (not crushed to ~0 by TabPFN!)
        dh = next((e for e in ai_edges if e["source_id"] == duschen["id"] and e["target_id"] == hygiene["id"]), None)
        self.assertIsNotNone(dh)
        self.assertAlmostEqual(float(dh["weight"]), 1.0, places=2)
        self.assertFalse(bool(dh.get("is_ai")))

    def test_rolling_7d_and_30d_hour_exact_today(self) -> None:
        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        w_h = client.post("/api/habits", json={"name": "W-Limit", "kind": "max", "target": 5, "target_period": "week"}).json()
        m_h = client.post("/api/habits", json={"name": "M-Limit", "kind": "max", "target": 10, "target_period": "month"}).json()

        # Exact cutoff at 2026-12-07T16:00:00 -> 7d = 2026-11-30T16:00:00, 30d = 2026-11-07T16:00:00
        client.post("/api/events", json={"habit_id": w_h["id"], "amount": 2, "occurred_at": "2026-11-30T15:30:00"})
        client.post("/api/events", json={"habit_id": w_h["id"], "amount": 1, "occurred_at": "2026-11-30T16:30:00"})
        client.post("/api/events", json={"habit_id": w_h["id"], "amount": 1, "occurred_at": "2026-12-07T10:00:00"})

        client.post("/api/events", json={"habit_id": m_h["id"], "amount": 4, "occurred_at": "2026-11-07T15:30:00"})
        client.post("/api/events", json={"habit_id": m_h["id"], "amount": 3, "occurred_at": "2026-11-07T16:30:00"})

        s_now = compute_day_summary(day="2026-12-07", db_path=self.db, now_dt=datetime(2026, 12, 7, 16, 0, 0))
        cw = next(h for h in s_now["habits"] if h["id"] == w_h["id"])
        cm = next(h for h in s_now["habits"] if h["id"] == m_h["id"])
        # Nov 30 15:30 rolled out; only Nov 30 16:30 (+1) + Dec 7 10:00 (+1) = 2.0 remain!
        self.assertEqual(cw["period_effective"], 2.0)
        # Nov 7 15:30 rolled out; only Nov 7 16:30 (+3) remains!
        self.assertEqual(cm["period_effective"], 3.0)

    def test_state_pulse_modes_and_privacy(self) -> None:
        from daily.analytics import compute_state_pulse

        app = create_app(db_path=self.db, enable_nudge_loop=False)
        client = TestClient(app)

        # 1. Empty DB -> neutral
        p0 = client.get("/api/pulse").json()
        self.assertTrue(p0["ok"])
        self.assertEqual(p0["mode"], "neutral")
        self.assertEqual(p0["axes_sampled"], 0)

        # 2. High clarity & drive + low stress -> deep; private note MUST never leak!
        secret_note = "PRIVATE_SECRET_JOURNAL_TEXT_9981"
        now_iso = datetime.now().replace(microsecond=0).isoformat()
        client.post(
            "/api/snapshots",
            json={
                "ratings": {"stimmung": 4, "mental-fit": 5, "antrieb": 5, "stress": 2},
                "note": secret_note,
                "occurred_at": now_iso,
            },
        )
        r_deep = client.get("/api/pulse")
        self.assertEqual(r_deep.status_code, 200)
        self.assertNotIn(secret_note, r_deep.text)
        pd = r_deep.json()
        self.assertEqual(pd["mode"], "deep")
        self.assertGreaterEqual(pd["energy"], 0.75)
        self.assertAlmostEqual(pd["stress"], 0.25, places=2)
        self.assertTrue(pd["fresh"])

        # 3. High stress snapshot -> recovery
        later_iso = (datetime.now() + timedelta(minutes=2)).replace(microsecond=0).isoformat()
        client.post(
            "/api/snapshots",
            json={
                "ratings": {"stress": 5, "anspannung": 4, "mental-fit": 2},
                "note": "SEHR_STRESSIG_GEHEIM",
                "occurred_at": later_iso,
            },
        )
        pr = compute_state_pulse(db_path=self.db, now=datetime.now() + timedelta(minutes=5))
        self.assertEqual(pr["mode"], "recovery")
        self.assertGreaterEqual(pr["stress"], 0.75)
        self.assertNotIn("SEHR_STRESSIG_GEHEIM", str(pr))


if __name__ == "__main__":
    unittest.main()
