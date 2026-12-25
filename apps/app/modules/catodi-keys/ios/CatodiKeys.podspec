Pod::Spec.new do |s|
  s.name           = 'CatodiKeys'
  s.version        = '0.1.0'
  s.summary        = "A hardware keyboard's keys in the player"
  s.author         = 'Catodi'
  s.homepage       = 'https://catodi.tv'
  s.license        = 'UNLICENSED'
  s.platforms      = { :ios => '16.4', :tvos => '16.4' } # on the Apple TV only what it decodes and the build
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files   = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
