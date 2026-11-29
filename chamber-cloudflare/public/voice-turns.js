const SPEECH_PAUSE_MS = 1250;

const BENGALI_DIGITS = '০১২৩৪৫৬৭৮৯';
const BENGALI_NUMBERS = [
  'শূন্য', 'এক', 'দুই', 'তিন', 'চার', 'পাঁচ', 'ছয়', 'সাত', 'আট', 'নয়',
  'দশ', 'এগারো', 'বারো', 'তেরো', 'চৌদ্দ', 'পনেরো', 'ষোলো', 'সতেরো', 'আঠারো', 'উনিশ',
  'বিশ', 'একুশ', 'বাইশ', 'তেইশ', 'চব্বিশ', 'পঁচিশ', 'ছাব্বিশ', 'সাতাশ', 'আটাশ', 'ঊনত্রিশ',
  'ত্রিশ', 'একত্রিশ', 'বত্রিশ', 'তেত্রিশ', 'চৌত্রিশ', 'পঁয়ত্রিশ', 'ছত্রিশ', 'সাঁইত্রিশ', 'আটত্রিশ', 'ঊনচল্লিশ',
  'চল্লিশ', 'একচল্লিশ', 'বিয়াল্লিশ', 'তেতাল্লিশ', 'চুয়াল্লিশ', 'পঁয়তাল্লিশ', 'ছেচল্লিশ', 'সাতচল্লিশ', 'আটচল্লিশ', 'ঊনপঞ্চাশ',
  'পঞ্চাশ', 'একান্ন', 'বাহান্ন', 'তিপ্পান্ন', 'চুয়ান্ন', 'পঞ্চান্ন', 'ছাপ্পান্ন', 'সাতান্ন', 'আটান্ন', 'ঊনষাট', 'ষাট',
];

function spokenBookingMessage({message, serial}) {
  if (!serial || !message) return message;
  const numberWord = (digits) => {
    const value = Number(digits.replace(/[০-৯]/g, (digit) => BENGALI_DIGITS.indexOf(digit)));
    return BENGALI_NUMBERS[value] ?? digits;
  };
  return message
    .replace(/^আপনার সিরিয়াল ([০-৯]+) নম্বর।/, (_, number) => `আপনার সিরিয়াল ${numberWord(number)} নম্বর।`)
    .replace(/(^|। )শুক্রবার (সকাল|দুপুর|বিকেল) ([০-৯]+)(?: বেজে ([০-৯]+) মিনিটে|টায়) আসবেন।/,
      (_, prefix, period, hour, minute) => {
        const time = minute ? `${numberWord(hour)}টা বেজে ${numberWord(minute)} মিনিটে` : `${numberWord(hour)}টায়`;
        return `${prefix}শুক্রবার ${period} ${time} আসবেন।`;
      });
}

class VoiceTurns {
  constructor(send, status, transcript, fetchTts) {
    this.send = send;
    this.status = status;
    this.transcript = transcript;
    this.fetchTts = fetchTts;
    this.audio = new Audio();
    this.autoListen = false;
  }

  stop() {
    this.cancelAudio?.();
    this.cancelListening?.();
  }

  close() {
    this.autoListen = false;
    this.stop();
  }

  speak(reply, active) {
    this.stop();
    const clip = demoAudio(reply);
    const spokenMessage = spokenBookingMessage(reply);
    const audio = this.audio;
    let cancelled = false;
    let sentence;
    let ttsUrl;
    const controller = new AbortController();
    const engine = window.speechSynthesis;
    this.status('এজেন্ট বলছে…', 'speaking');
    const clearAudioHandlers = () => {
      cancelled = true;
      this.cancelAudio = undefined;
      audio.onended = audio.onerror = null;
      if (ttsUrl) {
        URL.revokeObjectURL(ttsUrl);
        ttsUrl = undefined;
      }
    };
    this.cancelAudio = () => {
      controller.abort();
      clearAudioHandlers();
      audio.pause();
      if (sentence) engine?.cancel();
    };
    const finish = () => {
      if (cancelled) return;
      clearAudioHandlers();
      if (!active) this.status('');
      else if (this.autoListen) this.listen();
      else this.status('এবার আপনার পালা। সময় নিয়ে বলুন বা লিখুন।', 'ready');
    };
    const fail = () => {
      if (cancelled) return;
      finish();
      if (!this.cancelListening) this.status('অডিও আবার শুনতে “এজেন্টের কথা শুনুন” চাপুন।', 'ready');
    };
    const playFile = () => {
      if (cancelled) return;
      audio.onended = finish;
      audio.onerror = fail;
      audio.src = '/voice/' + clip + '.mp3?v=4';
      audio.play().catch(fail);
    };
    const playFallback = () => {
      if (cancelled) return;
      const voice = clip === 'confirm' || !clip
        ? engine?.getVoices().find(({lang}) => lang.toLowerCase().startsWith('bn'))
        : null;
      if (voice) {
        this.status('সঠিক তথ্য ডিভাইসের বাংলা কণ্ঠে পড়া হচ্ছে…', 'device');
        sentence = new SpeechSynthesisUtterance(spokenMessage);
        sentence.voice = voice;
        sentence.lang = voice.lang;
        sentence.rate = 0.93;
        sentence.onend = finish;
        sentence.onerror = clip ? playFile : finish;
        engine.speak(sentence);
      } else if (clip) playFile();
      else finish();
    };
    if (this.fetchTts && spokenMessage) {
      this.fetchTts(spokenMessage, controller.signal).then((url) => {
        if (cancelled) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        if (!url) {
          playFallback();
          return;
        }
        ttsUrl = url;
        audio.onended = finish;
        audio.onerror = playFallback;
        audio.src = ttsUrl;
        audio.play().catch(fail);
      }).catch(() => {
        if (!cancelled) playFallback();
      });
    } else playFallback();
  }

  listen() {
    if (this.cancelListening) {
      this.stopAndSend?.();
      return;
    }
    this.stop();
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      this.autoListen = false;
      this.status('এই ব্রাউজারে কথার ইনপুট নেই। নিচে লিখে উত্তর দিন।', 'ready');
      return;
    }
    const recognition = new Recognition();
    recognition.lang = 'bn-BD';
    recognition.continuous = true;
    recognition.interimResults = true;
    let finalText = '';
    let latestText = '';
    let timer;
    let stream;
    let closed = false;
    let listening = false;
    let finishing = false;
    let retries = 0;

    const releaseMic = () => {
      stream?.getTracks().forEach((track) => track.stop());
      stream = undefined;
    };
    this.cancelListening = () => {
      closed = true;
      clearTimeout(timer);
      this.cancelListening = undefined;
      this.stopAndSend = undefined;
      if (listening) {
        listening = false;
        try { recognition.abort(); } catch {}
      }
      releaseMic();
    };
    const complete = () => {
      if (closed) return;
      const text = finalText.trim();
      this.cancelListening?.();
      if (text && text === latestText.trim()) this.send(text);
      else this.status(latestText
        ? 'কথাটা পুরো ধরা যায়নি। নিচের লেখাটি দেখে “বলুন” চাপুন, অথবা আবার বলুন।'
        : 'কথা ধরা যায়নি। মাইক্রোফোনের ইনপুট দেখে আবার বলুন বা লিখে উত্তর দিন।', 'ready');
    };
    const finishSpeech = () => {
      if (closed || finishing) return;
      clearTimeout(timer);
      finishing = true;
      if (listening) recognition.stop();
      else complete();
    };
    this.stopAndSend = finishSpeech;
    recognition.onstart = () => {
      if (!closed) this.status('শুনছি… স্বাভাবিক আওয়াজে কথা বলুন।', 'listening');
    };
    recognition.onresult = ({results}) => {
      if (closed) return;
      clearTimeout(timer);
      const parts = Array.from(results);
      finalText = parts.filter((result) => result.isFinal).map((result) => result[0].transcript).join(' ').trim();
      latestText = parts.map((result) => result[0].transcript).join(' ').trim();
      this.transcript(latestText);
      if (latestText && !finishing) {
        if (parts.every((result) => result.isFinal)) {
          timer = setTimeout(complete, SPEECH_PAUSE_MS);
        }
      }
    };
    recognition.onspeechstart = () => clearTimeout(timer);
    recognition.onspeechend = () => {
      if (closed || finishing || !latestText) return;
      clearTimeout(timer);
      timer = setTimeout(finishSpeech, SPEECH_PAUSE_MS);
    };
    const fallback = (text) => {
      this.cancelListening?.();
      this.autoListen = false;
      this.status(text, 'ready');
    };
    recognition.onerror = ({error}) => {
      if (closed || error === 'no-speech' || error === 'aborted') return;
      listening = false;
      if (error === 'audio-capture' && stream && !finishing) {
        releaseMic();
        return; // The end event retries with the browser's default input.
      }
      if (error === 'not-allowed' || error === 'service-not-allowed') {
        fallback('মাইক্রোফোনের অনুমতি দেওয়া হয়নি। ব্রাউজার থেকে মাইক্রোফোন Allow করুন।');
      } else if (error === 'network') {
        fallback('ইন্টারনেট সমস্যায় মাইক্রোফোন কাজ করছে না। নিচে লিখে উত্তর দিন।');
      } else {
        fallback('মাইক্রোফোনে কথা ধরা যায়নি। আবার চেষ্টা করুন বা লিখে বলুন।');
      }
    };
    recognition.onend = () => {
      if (closed) return;
      listening = false;
      if (finishing || latestText) {
        complete();
      } else if (retries < 2) {
        retries++;
        timer = setTimeout(start, 180);
      } else {
        complete();
      }
    };
    const start = () => {
      if (closed) return;
      try {
        const track = stream?.getAudioTracks()[0];
        if (track?.readyState === 'live') recognition.start(track);
        else recognition.start();
        listening = true;
      } catch {
        if (stream) {
          releaseMic();
          start();
        } else {
          fallback('মাইক্রোফোন চালু করা যায়নি। লিখে উত্তর দিন।');
        }
      }
    };
    this.autoListen = true;
    this.status('মাইক্রোফোন প্রস্তুত হচ্ছে…', 'listening');
    // Chromium supports selecting a processed MediaStreamTrack in SpeechRecognition.
    const chromium = Number(navigator.userAgent.match(/Chrom(?:e|ium)\/(\d+)/)?.[1]);
    if (chromium >= 135 && navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices.getUserMedia({
        audio: {autoGainControl: {ideal: true}, noiseSuppression: {ideal: true}, echoCancellation: {ideal: true}},
      }).then((mic) => {
        if (closed) {
          mic.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = mic;
        start();
      }).catch(start);
    } else start();
  }
}
