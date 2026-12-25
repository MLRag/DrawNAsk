const status = document.getElementById('status');
const returnTab = new URLSearchParams(location.search).get('return');
document.getElementById('allow').onclick = async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop());
    status.textContent = 'Microphone allowed. Starting recording…';
    if (returnTab !== null) await chrome.runtime.sendMessage({ type: 'de-mic-granted', returnTab });
    else status.textContent = 'Microphone allowed. You can close this tab.';
  } catch (e) { status.textContent = 'Microphone not allowed: ' + e.message + '. Check chrome://settings/content/microphone and your system microphone privacy settings.'; }
};
