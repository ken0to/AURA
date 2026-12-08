import Accelerate
import AVFoundation
import Foundation

// MARK: - AudioCaptureService
// Real-time FFT audio spectrum analyzer using AVAudioEngine + Accelerate vDSP.
// Never fabricates fake spectrum data when audio capture is inactive or unavailable.

final class AudioCaptureService {
    static let shared = AudioCaptureService()

    var onSpectrum: (([Float], Float, Float, Float) -> Void)?
    var onStatusChange: ((AudioReactiveState) -> Void)?

    private var engine: AVAudioEngine?
    private var isRunning = false
    private let bandCount = 32
    private var smoothedBands = [Float](repeating: 0, count: 32)
    private var lastEmitTime: CFAbsoluteTime = 0

    private init() {}

    func start() {
        guard !isRunning else { return }

        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            startEngine()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted {
                        self?.startEngine()
                    } else {
                        self?.onStatusChange?(AudioReactiveState(
                            status: "permission_denied",
                            statusDetail: "Audio input permission denied in System Settings → Privacy & Security → Microphone"
                        ))
                    }
                }
            }
        case .denied, .restricted:
            onStatusChange?(AudioReactiveState(
                status: "permission_denied",
                statusDetail: "Audio input permission denied — allow AURA in System Settings → Microphone (or route via BlackHole)"
            ))
        @unknown default:
            onStatusChange?(AudioReactiveState(
                status: "unavailable",
                statusDetail: "Audio capture unavailable on this device"
            ))
        }
    }

    func stop() {
        guard isRunning else { return }
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        isRunning = false
        smoothedBands = [Float](repeating: 0, count: bandCount)
        onStatusChange?(.inactive)
    }

    private func startEngine() {
        let audioEngine = AVAudioEngine()
        let inputNode = audioEngine.inputNode
        let format = inputNode.outputFormat(forBus: 0)

        guard format.sampleRate > 0, format.channelCount > 0 else {
            onStatusChange?(AudioReactiveState(
                status: "unavailable",
                statusDetail: "No active audio input device detected"
            ))
            return
        }

        let bufferSize: AVAudioFrameCount = 1024
        inputNode.installTap(onBus: 0, bufferSize: bufferSize, format: format) { [weak self] buffer, _ in
            self?.processAudioBuffer(buffer)
        }

        do {
            try audioEngine.start()
            self.engine = audioEngine
            self.isRunning = true
            onStatusChange?(AudioReactiveState(
                status: "active",
                statusDetail: "Live audio spectrum active (\(Int(format.sampleRate)) Hz)"
            ))
        } catch {
            onStatusChange?(AudioReactiveState(
                status: "unavailable",
                statusDetail: "Could not start audio engine: \(error.localizedDescription)"
            ))
        }
    }

    private func processAudioBuffer(_ buffer: AVAudioPCMBuffer) {
        let now = CFAbsoluteTimeGetCurrent()
        if now - lastEmitTime < (1.0 / 45.0) { return } // throttle to ~45Hz for smooth 60fps interpolation with low CPU
        lastEmitTime = now

        guard let channelData = buffer.floatChannelData?[0] else { return }
        let frameCount = Int(buffer.frameLength)
        let n = 1024
        guard frameCount >= 256 else { return }

        var samples = [Float](repeating: 0, count: n)
        let copyCount = min(frameCount, n)
        for i in 0..<copyCount {
            samples[i] = channelData[i]
        }

        // Apply Hann window
        var window = [Float](repeating: 0, count: n)
        vDSP_hann_window(&window, vDSP_Length(n), Int32(vDSP_HANN_NORM))
        vDSP_vmul(samples, 1, window, 1, &samples, 1, vDSP_Length(n))

        // Real FFT
        let log2n = vDSP_Length(round(log2(Double(n))))
        guard let fftSetup = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2)) else { return }
        defer { vDSP_destroy_fftsetup(fftSetup) }

        let halfN = n / 2
        var realp = [Float](repeating: 0, count: halfN)
        var imagp = [Float](repeating: 0, count: halfN)
        var magnitudes = [Float](repeating: 0, count: halfN)

        realp.withUnsafeMutableBufferPointer { rBuf in
            imagp.withUnsafeMutableBufferPointer { iBuf in
                var splitComplex = DSPSplitComplex(realp: rBuf.baseAddress!, imagp: iBuf.baseAddress!)
                samples.withUnsafeBufferPointer { sBuf in
                    sBuf.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: halfN) { cPtr in
                        vDSP_ctoz(cPtr, 2, &splitComplex, 1, vDSP_Length(halfN))
                    }
                }
                vDSP_fft_zrip(fftSetup, &splitComplex, 1, log2n, FFTDirection(FFT_FORWARD))
                vDSP_zvmags(&splitComplex, 1, &magnitudes, 1, vDSP_Length(halfN))
            }
        }

        // Convert to 32 logarithmic frequency bands normalized 0...1
        var bands = [Float](repeating: 0, count: bandCount)
        let minBin = 1.0
        let maxBin = Double(halfN - 1)

        for b in 0..<bandCount {
            let f0 = minBin * pow(maxBin / minBin, Double(b) / Double(bandCount))
            let f1 = minBin * pow(maxBin / minBin, Double(b + 1) / Double(bandCount))
            let startIdx = max(1, Int(floor(f0)))
            let endIdx = max(startIdx + 1, min(halfN, Int(ceil(f1))))

            var sum: Float = 0
            for k in startIdx..<endIdx {
                sum += sqrt(max(0, magnitudes[k]))
            }
            let avg = sum / Float(endIdx - startIdx)
            let db = 20.0 * log10(max(avg / Float(n) * 4.0, 1e-6))
            let normalized = max(0, min(1, (db + 58.0) / 52.0))
            // Smooth attack/decay
            let prev = smoothedBands[b]
            let coeff: Float = normalized > prev ? 0.55 : 0.22
            smoothedBands[b] = prev + (normalized - prev) * coeff
            bands[b] = smoothedBands[b]
        }

        let bass = bands[0..<6].reduce(0, +) / 6.0
        let mid = bands[6..<18].reduce(0, +) / 12.0
        let treble = bands[18..<32].reduce(0, +) / 14.0

        onSpectrum?(bands, bass, mid, treble)
    }
}
