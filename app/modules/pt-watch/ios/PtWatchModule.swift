import ExpoModulesCore
import Foundation
import HealthKit
import WorkoutKit

// #64. Input is app/src/watch.js toNativePlan output; each plan gets a result {id, ok, error?}.
// Error codes are shown to the model by get_watch_workouts, so keep them short and stable.
public class PtWatchModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PtWatch")

    AsyncFunction("isSupported") { () -> Bool in
      if #available(iOS 17.0, *) { return WorkoutScheduler.isSupported }
      return false
    }

    // "authorized" | "denied" | "restricted" | "not_determined" | "unsupported"
    AsyncFunction("requestAuthorization") { () async -> String in
      guard #available(iOS 17.0, *), WorkoutScheduler.isSupported else { return "unsupported" }
      switch await WorkoutScheduler.shared.requestAuthorization() {
      case .authorized: return "authorized"
      case .denied: return "denied"
      case .restricted: return "restricted"
      case .notDetermined: return "not_determined"
      @unknown default: return "unknown"
      }
    }

    AsyncFunction("schedule") { (plans: [[String: Any]]) async -> [[String: Any]] in
      guard #available(iOS 17.0, *) else {
        return plans.map { ["id": $0["id"] ?? 0, "ok": false, "error": "ios_too_old"] }
      }
      return await PtWatchScheduler.schedule(plans)
    }

    // Removes this app's plans with these UUIDs from the watch (cancel_watch_workout). Returns the UUIDs that are
    // now off the watch, including ones that were not on it; invalid UUIDs are left out.
    AsyncFunction("remove") { (uuids: [String]) async -> [String] in
      guard #available(iOS 17.0, *) else { return [] }
      return await PtWatchScheduler.remove(uuids)
    }
  }
}

struct PlanError: Error { let code: String }

@available(iOS 17.0, *)
enum PtWatchScheduler {
  static func schedule(_ plans: [[String: Any]]) async -> [[String: Any]] {
    let scheduler = WorkoutScheduler.shared
    let scheduled = await scheduler.scheduledWorkouts
    let existing = Set(scheduled.map { $0.plan.id })
    var count = existing.count
    // Room for new ones: this app's own plans dated before today (missed or already done) are removed first,
    // oldest first, and only when the watch is full. Nothing else on the watch is touched.
    let cal = gregorian
    let today = cal.startOfDay(for: Date())
    // Plans in this batch are never cleared: one already on the watch is acked ok just below (review of e8ea9c3).
    let batch = Set(plans.compactMap { UUID(uuidString: $0["uuid"] as? String ?? "") })
    var stale = scheduled
      .compactMap { s -> (ScheduledWorkoutPlan, Date)? in
        guard !batch.contains(s.plan.id), let d = cal.date(from: s.date), d < today else { return nil }
        return (s, d)
      }
      .sorted { $0.1 < $1.1 }
      .map { $0.0 }
    var out: [[String: Any]] = []
    for p in plans {
      let id = p["id"] ?? 0
      do {
        guard let uuid = UUID(uuidString: p["uuid"] as? String ?? "") else { throw PlanError(code: "invalid_plan") }
        if existing.contains(uuid) { out.append(["id": id, "ok": true]); continue } // already on the watch
        // Build first, so a plan that fails (e.g. ios_too_old) never clears an old workout off the watch.
        let workout = try customWorkout(p)
        let when = try dateComponents(p)
        if count >= WorkoutScheduler.maxAllowedScheduledWorkoutCount, !stale.isEmpty {
          let old = stale.removeFirst()
          await scheduler.remove(old.plan, at: old.date)
          count -= 1
        }
        if count >= WorkoutScheduler.maxAllowedScheduledWorkoutCount { throw PlanError(code: "watch_full") }
        await scheduler.schedule(WorkoutPlan(.custom(workout), id: uuid), at: when)
        count += 1
        out.append(["id": id, "ok": true])
      } catch let e as PlanError {
        out.append(["id": id, "ok": false, "error": e.code])
      } catch {
        out.append(["id": id, "ok": false, "error": "invalid_plan"])
      }
    }
    return out
  }

  static func remove(_ uuids: [String]) async -> [String] {
    let wanted = Dictionary(uuids.compactMap { u in UUID(uuidString: u).map { ($0, u) } }, uniquingKeysWith: { a, _ in a })
    for s in await WorkoutScheduler.shared.scheduledWorkouts where wanted[s.plan.id] != nil {
      await WorkoutScheduler.shared.remove(s.plan, at: s.date)
    }
    return Array(wanted.values)
  }

  static let sports: [String: HKWorkoutActivityType] = [
    "running": .running, "cycling": .cycling, "walking": .walking, "hiking": .hiking, "rowing": .rowing,
    "elliptical": .elliptical, "hiit": .highIntensityIntervalTraining, "strength_training": .traditionalStrengthTraining,
  ]

  static func customWorkout(_ p: [String: Any]) throws -> CustomWorkout {
    guard let activity = sports[p["sport"] as? String ?? ""], CustomWorkout.supportsActivity(activity) else {
      throw PlanError(code: "unsupported_sport")
    }
    let location: HKWorkoutSessionLocationType = (p["location"] as? String) == "indoor" ? .indoor : .outdoor
    func step(_ d: [String: Any]?) throws -> WorkoutStep? {
      guard let d else { return nil }
      let g = try goal(d["goal"] as? [String: Any])
      guard CustomWorkout.supportsGoal(g, activity: activity, location: location) else { throw PlanError(code: "unsupported_goal") }
      let a = try alert(d["alert"] as? [String: Any])
      if let a, !CustomWorkout.supportsAlert(a, activity: activity, location: location) { throw PlanError(code: "unsupported_alert") }
      return WorkoutStep(goal: g, alert: a)
    }
    var blocks: [IntervalBlock] = []
    for b in p["blocks"] as? [[String: Any]] ?? [] {
      var steps: [IntervalStep] = []
      for s in b["steps"] as? [[String: Any]] ?? [] {
        guard let ws = try step(s) else { continue }
        steps.append(IntervalStep((s["purpose"] as? String) == "recovery" ? .recovery : .work, step: ws))
      }
      blocks.append(IntervalBlock(steps: steps, iterations: (b["iterations"] as? NSNumber)?.intValue ?? 1))
    }
    if blocks.isEmpty { throw PlanError(code: "invalid_plan") }
    return CustomWorkout(activity: activity, location: location, displayName: p["title"] as? String,
                         warmup: try step(p["warmup"] as? [String: Any]), blocks: blocks,
                         cooldown: try step(p["cooldown"] as? [String: Any]))
  }

  static func goal(_ d: [String: Any]?) throws -> WorkoutGoal {
    let value = (d?["value"] as? NSNumber)?.doubleValue
    switch d?["type"] as? String {
    case "time": guard let value else { throw PlanError(code: "invalid_plan") }; return .time(value, .seconds)
    case "distance": guard let value else { throw PlanError(code: "invalid_plan") }; return .distance(value, .meters)
    case nil, "open": return .open
    default: throw PlanError(code: "invalid_plan")
    }
  }

  // Foundation has no per-minute frequency unit; 1/min = 1/60 Hz (heart rate in bpm, cadence in rpm / spm).
  static let perMinute = UnitFrequency(symbol: "/min", converter: UnitConverterLinear(coefficient: 1.0 / 60.0))

  static func alert(_ d: [String: Any]?) throws -> (any WorkoutAlert)? {
    guard let d else { return nil }
    let lo = (d["min"] as? NSNumber)?.doubleValue ?? 0, hi = (d["max"] as? NSNumber)?.doubleValue ?? 0
    switch d["type"] as? String {
    case "speed":
      // init(target:metric:) is iOS 17.4+ (EAS build error on 3a88c83); there is no older speed alert.
      guard #available(iOS 17.4, *) else { throw PlanError(code: "ios_too_old") }
      return SpeedRangeAlert(target: Measurement(value: lo, unit: UnitSpeed.metersPerSecond)...Measurement(value: hi, unit: UnitSpeed.metersPerSecond), metric: .current)
    case "heart_rate":
      return HeartRateRangeAlert(target: Measurement(value: lo, unit: perMinute)...Measurement(value: hi, unit: perMinute))
    case "heart_rate_zone":
      return HeartRateZoneAlert(zone: (d["zone"] as? NSNumber)?.intValue ?? 1)
    case "power":
      // Same as speed: only the iOS 17.4+ initializer is used, so nothing unverified has to compile.
      guard #available(iOS 17.4, *) else { throw PlanError(code: "ios_too_old") }
      return PowerRangeAlert(target: Measurement(value: lo, unit: UnitPower.watts)...Measurement(value: hi, unit: UnitPower.watts), metric: .current)
    case "cadence":
      return CadenceRangeAlert(target: Measurement(value: lo, unit: perMinute)...Measurement(value: hi, unit: perMinute))
    default: throw PlanError(code: "invalid_plan")
    }
  }

  // Gregorian calendar in the local time zone: server dates are Gregorian YYYY-MM-DD, and Calendar.current may be
  // Buddhist or Japanese (review of 1404b2e).
  static var gregorian: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone.current
    return c
  }

  // Local date (and time if given). The server accepts yesterday in Korea time (for users west of Korea), so a date
  // already past here is moved to today, without a time, rather than scheduled in the past.
  static func dateComponents(_ p: [String: Any]) throws -> DateComponents {
    guard let y = (p["year"] as? NSNumber)?.intValue, let m = (p["month"] as? NSNumber)?.intValue, let d = (p["day"] as? NSNumber)?.intValue
    else { throw PlanError(code: "invalid_plan") }
    let cal = gregorian
    var c = DateComponents(calendar: cal, timeZone: TimeZone.current, year: y, month: m, day: d)
    guard let day = cal.date(from: c) else { throw PlanError(code: "invalid_plan") }
    if day < cal.startOfDay(for: Date()) {
      let t = cal.dateComponents([.year, .month, .day], from: Date())
      return DateComponents(calendar: cal, timeZone: TimeZone.current, year: t.year, month: t.month, day: t.day)
    }
    if let h = (p["hour"] as? NSNumber)?.intValue { c.hour = h; c.minute = (p["minute"] as? NSNumber)?.intValue ?? 0 }
    return c
  }
}
