import AudioToolbox
import CoreAudio
import Foundation

// MARK: - SystemVolumeService
// Reads, controls, and listens in real time to macOS System Output Volume & Mute via CoreAudio.
// When the user presses their MacBook volume/mute keys, AURA's volume bar updates instantaneously.

final class SystemVolumeService {
    static let shared = SystemVolumeService()

    var onVolumeChanged: ((Double, Bool) -> Void)?

    private var currentDeviceID: AudioObjectID = kAudioObjectUnknown
    private var defaultDeviceListenerBlock: AudioObjectPropertyListenerBlock?
    private var volumeListenerBlock: AudioObjectPropertyListenerBlock?
    private var muteListenerBlock: AudioObjectPropertyListenerBlock?
    private let queue = DispatchQueue(label: "aura.coreaudio.volume", qos: .userInteractive)

    private init() {}

    func start() {
        attachDefaultDeviceListener()
        bindToDefaultOutputDevice()
        emitCurrentState()
    }

    func stop() {
        detachDeviceListeners()
        if let block = defaultDeviceListenerBlock {
            var addr = AudioObjectPropertyAddress(
                mSelector: kAudioHardwarePropertyDefaultOutputDevice,
                mScope: kAudioObjectPropertyScopeGlobal,
                mElement: kAudioObjectPropertyElementMain
            )
            AudioObjectRemovePropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &addr, queue, block)
            defaultDeviceListenerBlock = nil
        }
    }

    // MARK: - Read & Write System Volume

    func getVolume() -> Double {
        let device = defaultOutputDeviceID()
        guard device != kAudioObjectUnknown else { return 0.85 }

        // Prefer VirtualMainVolume (standard macOS system volume across built-in speakers, AirPods, HDMI, etc.)
        var vol: Float32 = 0.85
        var size = UInt32(MemoryLayout<Float32>.size)
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwareServiceDeviceProperty_VirtualMainVolume,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )

        if AudioObjectHasProperty(device, &addr),
           AudioObjectGetPropertyData(device, &addr, 0, nil, &size, &vol) == noErr {
            return max(0.0, min(1.0, Double(vol)))
        }

        // Fallback to channel 1 scalar volume
        addr.mSelector = kAudioDevicePropertyVolumeScalar
        addr.mElement = 1
        if AudioObjectHasProperty(device, &addr),
           AudioObjectGetPropertyData(device, &addr, 0, nil, &size, &vol) == noErr {
            return max(0.0, min(1.0, Double(vol)))
        }
        return 0.85
    }

    func isMuted() -> Bool {
        let device = defaultOutputDeviceID()
        guard device != kAudioObjectUnknown else { return false }

        var muted: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyMute,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
        if AudioObjectHasProperty(device, &addr),
           AudioObjectGetPropertyData(device, &addr, 0, nil, &size, &muted) == noErr {
            return muted != 0
        }
        return getVolume() <= 0.001
    }

    func setVolume(_ value: Double) {
        let clamped = Float32(max(0.0, min(1.0, value)))
        let device = defaultOutputDeviceID()
        guard device != kAudioObjectUnknown else { return }

        var vol = clamped
        let size = UInt32(MemoryLayout<Float32>.size)
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwareServiceDeviceProperty_VirtualMainVolume,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )

        if AudioObjectHasProperty(device, &addr) {
            AudioObjectSetPropertyData(device, &addr, 0, nil, size, &vol)
        } else {
            addr.mSelector = kAudioDevicePropertyVolumeScalar
            for ch: UInt32 in [0, 1, 2] {
                addr.mElement = ch
                if AudioObjectHasProperty(device, &addr) {
                    AudioObjectSetPropertyData(device, &addr, 0, nil, size, &vol)
                }
            }
        }

        // Unmute automatically when raising volume above 0
        if clamped > 0.005 {
            setMute(false)
        }
        emitCurrentState()
    }

    func setMute(_ mute: Bool) {
        let device = defaultOutputDeviceID()
        guard device != kAudioObjectUnknown else { return }

        var val: UInt32 = mute ? 1 : 0
        let size = UInt32(MemoryLayout<UInt32>.size)
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyMute,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
        if AudioObjectHasProperty(device, &addr) {
            AudioObjectSetPropertyData(device, &addr, 0, nil, size, &val)
        }
        emitCurrentState()
    }

    func toggleMute() {
        setMute(!isMuted())
    }

    // MARK: - CoreAudio Hardware Listeners

    private func defaultOutputDeviceID() -> AudioObjectID {
        var deviceID = kAudioObjectUnknown
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &deviceID)
        return status == noErr ? deviceID : kAudioObjectUnknown
    }

    private func attachDefaultDeviceListener() {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            self?.bindToDefaultOutputDevice()
            self?.emitCurrentState()
        }
        defaultDeviceListenerBlock = block
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &addr, queue, block)
    }

    private func bindToDefaultOutputDevice() {
        detachDeviceListeners()
        let device = defaultOutputDeviceID()
        guard device != kAudioObjectUnknown else { return }
        currentDeviceID = device

        let volBlock: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            self?.emitCurrentState()
        }
        volumeListenerBlock = volBlock

        var volAddr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwareServiceDeviceProperty_VirtualMainVolume,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
        if AudioObjectHasProperty(device, &volAddr) {
            AudioObjectAddPropertyListenerBlock(device, &volAddr, queue, volBlock)
        } else {
            volAddr.mSelector = kAudioDevicePropertyVolumeScalar
            volAddr.mElement = 1
            if AudioObjectHasProperty(device, &volAddr) {
                AudioObjectAddPropertyListenerBlock(device, &volAddr, queue, volBlock)
            }
        }

        let muteBlock: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            self?.emitCurrentState()
        }
        muteListenerBlock = muteBlock
        var muteAddr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyMute,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
        if AudioObjectHasProperty(device, &muteAddr) {
            AudioObjectAddPropertyListenerBlock(device, &muteAddr, queue, muteBlock)
        }
    }

    private func detachDeviceListeners() {
        guard currentDeviceID != kAudioObjectUnknown else { return }
        if let block = volumeListenerBlock {
            var addr = AudioObjectPropertyAddress(
                mSelector: kAudioHardwareServiceDeviceProperty_VirtualMainVolume,
                mScope: kAudioDevicePropertyScopeOutput,
                mElement: kAudioObjectPropertyElementMain
            )
            AudioObjectRemovePropertyListenerBlock(currentDeviceID, &addr, queue, block)
            addr.mSelector = kAudioDevicePropertyVolumeScalar
            addr.mElement = 1
            AudioObjectRemovePropertyListenerBlock(currentDeviceID, &addr, queue, block)
            volumeListenerBlock = nil
        }
        if let block = muteListenerBlock {
            var addr = AudioObjectPropertyAddress(
                mSelector: kAudioDevicePropertyMute,
                mScope: kAudioDevicePropertyScopeOutput,
                mElement: kAudioObjectPropertyElementMain
            )
            AudioObjectRemovePropertyListenerBlock(currentDeviceID, &addr, queue, block)
            muteListenerBlock = nil
        }
        currentDeviceID = kAudioObjectUnknown
    }

    private func emitCurrentState() {
        let vol = getVolume()
        let muted = isMuted()
        DispatchQueue.main.async { [weak self] in
            self?.onVolumeChanged?(vol, muted)
        }
    }
}
