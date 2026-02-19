import { useState, useRef, useEffect } from 'react';
import { Mic, MicOff, Loader2, Volume2, AlertCircle } from 'lucide-react';

const SERVER_HOST = 'aivision.tail7c1d28.ts.net';
const SESSION_ID = 'test_session_001';

const HTTP_BASE_URL = `https://${SERVER_HOST}`;
const WS_VOICE_URL = `wss://${SERVER_HOST}/ws/voice/${SESSION_ID}`;

const getWsUrl = () => {
  return `wss://${SERVER_HOST}/ws/voice/`;
};

interface AudioProcessor {
  audioContext: AudioContext;
  mediaStream: MediaStream;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
}

export default function VoiceChat() {
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(true);
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [partialTranscript, setPartialTranscript] = useState('');
  const [llmResponse, setLlmResponse] = useState('');
  const [partialLlmResponse, setPartialLlmResponse] = useState('');
  const [error, setError] = useState('');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [debugInfo, setDebugInfo] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const audioProcessorRef = useRef<AudioProcessor | null>(null);
  const audioQueueRef = useRef<AudioBuffer[]>([]);
  const isPlayingRef = useRef(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const sessionId = useRef(`session-${Date.now()}`);

  useEffect(() => {
    testServerConnection();
    return () => {
      disconnectWebSocket();
      stopRecording();
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
    };
  }, []);

  const testServerConnection = async () => {
    try {
      console.log('Testing server connection...');
      const response = await fetch(`${HTTP_BASE_URL}/health`, {
        mode: 'cors',
      });
      const data = await response.json();
      console.log('Server health check:', data);
      setDebugInfo(`Server status: ${JSON.stringify(data)}`);
      connectWebSocket();
    } catch (err) {
      console.error('Server test failed (this is expected if server is on private network):', err);
      setDebugInfo(`Attempting direct WebSocket connection...`);
      connectWebSocket();
    }
  };

  const connectWebSocket = () => {
    try {
      const wsUrl = getWsUrl() + sessionId.current;
      console.log('Connecting to WebSocket:', wsUrl);
      setDebugInfo(`Connecting to: ${wsUrl}`);

      const ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        console.log('WebSocket connected successfully');
        setDebugInfo('WebSocket: Connected');
        setIsConnected(true);
        setIsConnecting(false);
        setError('');
      };

      ws.onmessage = async (event) => {
        try {
          if (typeof event.data === 'string') {
            const data = JSON.parse(event.data);
            handleTextMessage(data);
          } else if (event.data instanceof Blob) {
            await handleAudioMessage(event.data);
          }
        } catch (err) {
          console.error('Error processing message:', err);
        }
      };

      ws.onerror = (event) => {
        console.error('WebSocket error event:', event);
        setError('WebSocket error occurred');
        setIsConnected(false);
        setIsConnecting(false);
      };

      ws.onclose = (event) => {
        console.log('WebSocket closed:', event.code, event.reason);
        setIsConnected(false);
        setDebugInfo(`WebSocket closed. Code: ${event.code}`);

        if (event.code !== 1000) {
          reconnectTimeoutRef.current = setTimeout(() => {
            console.log('Attempting to reconnect...');
            sessionId.current = `session-${Date.now()}`;
            connectWebSocket();
          }, 3000);
        }
      };

      wsRef.current = ws;
    } catch (err) {
      console.error('Connection error:', err);
      setError(`Connection failed: ${err}`);
      setIsConnecting(false);
    }
  };

  const disconnectWebSocket = () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
  };

  const handleTextMessage = (data: any) => {
    switch (data.type) {
      case 'stt_partial':
        setPartialTranscript(data.text);
        break;
      case 'stt_final':
        setTranscript(data.text);
        setPartialTranscript('');
        setIsProcessing(true);
        break;
      case 'llm_token':
        setPartialLlmResponse((prev) => prev + data.text);
        break;
      case 'llm_done':
        setLlmResponse(data.text);
        setPartialLlmResponse('');
        break;
      case 'tts_done':
        setIsProcessing(false);
        setIsSpeaking(false);
        break;
      case 'error':
        setError(data.text);
        setIsProcessing(false);
        break;
    }
  };

  const handleAudioMessage = async (blob: Blob) => {
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext();
    }

    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await audioContextRef.current.decodeAudioData(arrayBuffer);

    audioQueueRef.current.push(audioBuffer);
    setIsSpeaking(true);

    if (!isPlayingRef.current) {
      playNextAudio();
    }
  };

  const playNextAudio = () => {
    if (audioQueueRef.current.length === 0) {
      isPlayingRef.current = false;
      return;
    }

    isPlayingRef.current = true;
    const audioBuffer = audioQueueRef.current.shift()!;
    const source = audioContextRef.current!.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContextRef.current!.destination);

    source.onended = () => {
      playNextAudio();
    };

    source.start(0);
  };

  const startRecording = async () => {
    try {
      setError('');
      setTranscript('');
      setPartialTranscript('');
      setLlmResponse('');
      setPartialLlmResponse('');

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
        }
      });

      const audioContext = new AudioContext({ sampleRate: 16000 });
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);

      processor.onaudioprocess = (e) => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

        const inputData = e.inputBuffer.getChannelData(0);
        const pcmData = new Int16Array(inputData.length);

        for (let i = 0; i < inputData.length; i++) {
          const s = Math.max(-1, Math.min(1, inputData[i]));
          pcmData[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }

        wsRef.current.send(pcmData.buffer);
      };

      source.connect(processor);
      processor.connect(audioContext.destination);

      audioProcessorRef.current = {
        audioContext,
        mediaStream: stream,
        source,
        processor,
      };

      setIsRecording(true);
    } catch (err) {
      setError(`Microphone error: ${err}`);
    }
  };

  const stopRecording = () => {
    if (audioProcessorRef.current) {
      const { audioContext, mediaStream, source, processor } = audioProcessorRef.current;

      processor.disconnect();
      source.disconnect();
      mediaStream.getTracks().forEach(track => track.stop());
      audioContext.close();

      audioProcessorRef.current = null;
    }

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'end_audio' }));
    }

    setIsRecording(false);
  };

  const toggleRecording = () => {
    if (isRecording) {
      stopRecording();
    } else {
      startRecording();
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white">
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <div className="text-center mb-12">
          <h1 className="text-4xl font-bold mb-2">Voice Assistant</h1>
          <p className="text-sm">
            {isConnecting && 'Connecting...'}
            {isConnected && 'Connected to server'}
            {!isConnecting && !isConnected && 'Disconnected'}
          </p>
        </div>

        {debugInfo && (
          <div className="bg-slate-700/30 rounded-lg p-3 mb-4 text-xs text-slate-300 font-mono">
            {debugInfo}
          </div>
        )}

        <div className="bg-slate-800/50 backdrop-blur rounded-2xl p-8 shadow-2xl border border-slate-700/50 mb-8">
          <div className="flex justify-center mb-8">
            <button
              onClick={toggleRecording}
              disabled={!isConnected || isProcessing}
              className={`
                relative w-32 h-32 rounded-full transition-all duration-300 transform
                ${isRecording
                  ? 'bg-red-500 hover:bg-red-600 scale-110 shadow-lg shadow-red-500/50'
                  : 'bg-blue-500 hover:bg-blue-600 hover:scale-105 shadow-lg shadow-blue-500/30'
                }
                ${(!isConnected || isProcessing) && 'opacity-50 cursor-not-allowed'}
                disabled:hover:scale-100
              `}
            >
              {isProcessing ? (
                <Loader2 className="w-12 h-12 animate-spin mx-auto" />
              ) : isRecording ? (
                <MicOff className="w-12 h-12 mx-auto" />
              ) : (
                <Mic className="w-12 h-12 mx-auto" />
              )}

              {isRecording && (
                <span className="absolute inset-0 rounded-full bg-red-500 animate-ping opacity-75" />
              )}
            </button>
          </div>

          <div className="text-center mb-4">
            <p className="text-sm text-slate-400">
              {isRecording
                ? 'Listening... Click to stop'
                : isProcessing
                ? 'Processing...'
                : !isConnected
                ? 'Waiting for connection...'
                : 'Click microphone to start'}
            </p>
          </div>

          {!isConnected && !isConnecting && (
            <div className="flex items-start gap-3 bg-red-500/10 border border-red-500/50 rounded-lg p-4 mb-4">
              <AlertCircle className="w-5 h-5 text-red-400 flex-shrink-0 mt-0.5" />
              <div>
                <p className="text-red-400 text-sm font-semibold">Connection Failed</p>
                <p className="text-red-300 text-xs mt-1">
                  Unable to connect to the server. Ensure the server is running at:
                </p>
                <p className="text-red-200 text-xs mt-1 font-mono">
                  {HTTP_BASE_URL}
                </p>
              </div>
            </div>
          )}

          {isSpeaking && (
            <div className="flex items-center justify-center gap-2 text-green-400 mb-4">
              <Volume2 className="w-5 h-5 animate-pulse" />
              <span className="text-sm">Speaking...</span>
            </div>
          )}

          {error && (
            <div className="bg-red-500/10 border border-red-500/50 rounded-lg p-4 mb-4">
              <p className="text-red-400 text-sm">{error}</p>
            </div>
          )}

          {partialTranscript && (
            <div className="bg-slate-700/50 rounded-lg p-4 mb-4">
              <p className="text-xs text-slate-400 mb-1">Listening...</p>
              <p className="text-slate-300 italic">{partialTranscript}</p>
            </div>
          )}

          {transcript && (
            <div className="bg-blue-500/10 border border-blue-500/50 rounded-lg p-4 mb-4">
              <p className="text-xs text-blue-400 mb-2">You said:</p>
              <p className="text-white">{transcript}</p>
            </div>
          )}

          {(partialLlmResponse || llmResponse) && (
            <div className="bg-green-500/10 border border-green-500/50 rounded-lg p-4">
              <p className="text-xs text-green-400 mb-2">Assistant:</p>
              <p className="text-white">
                {llmResponse || partialLlmResponse}
                {partialLlmResponse && !llmResponse && (
                  <span className="inline-block w-2 h-4 bg-green-400 ml-1 animate-pulse" />
                )}
              </p>
            </div>
          )}
        </div>

        <div className="text-center text-sm text-slate-500">
          <p>Press the microphone button to speak</p>
          <p className="mt-1">Release to send your message</p>
        </div>
      </div>
    </div>
  );
}
