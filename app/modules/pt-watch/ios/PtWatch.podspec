Pod::Spec.new do |s|
  s.name           = 'PtWatch'
  s.version        = '0.1.0'
  s.summary        = 'Schedules PT Chris workouts on Apple Watch with WorkoutKit'
  s.author         = 'pt-chris'
  s.homepage       = 'https://personal-trainer-chris.capomatic.workers.dev'
  s.license        = 'UNLICENSED'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  # The app still runs on iOS 15/16; WorkoutKit (iOS 17) is weak-linked and guarded with #available.
  s.weak_frameworks = 'WorkoutKit'
  s.frameworks     = 'HealthKit'
  s.source_files   = '**/*.swift'
end
