const main = document.querySelector('#main');
const account = document.querySelector('#account');
const notice = document.querySelector('#notice');
let cleanup = () => {};
let noticeTimer;
let user;

function el(tag, attrs = {}, ...children) {
  const item = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) item.addEventListener(key.slice(2), value);
    else if (value !== undefined) item.setAttribute(key, value);
  }
  item.append(...children.filter(child => child !== null && child !== undefined));
  return item;
}
function message(text) {
  clearTimeout(noticeTimer);
  notice.textContent = text;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 5400);
}
async function api(path, data) {
  const options = data === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': data instanceof File ? 'video/mp4' : 'application/json' },
    body: data instanceof File ? data : JSON.stringify(data)
  };
  const res = await fetch('/api' + path, options);
  const result = await res.json();
  if (!res.ok) throw Object.assign(new Error(result.message), { state: result.state, status: res.status });
  return result;
}
function action(label, task, secondary = false) {
  return el('button', { type: 'button', class: secondary ? 'secondary' : '', onclick: async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await task(); } catch (error) { message(error.message); }
    finally { button.disabled = false; }
  } }, label);
}
function show(...nodes) {
  cleanup();
  cleanup = () => {};
  main.replaceChildren(...nodes);
  main.focus();
}
function heading(kicker, title, sub) {
  return el('section', { class: 'intro' }, el('p', { class: 'eyebrow' }, kicker), el('h1', {}, title),
    sub ? el('p', { class: 'muted' }, sub) : null);
}
function field(label, control) {
  return el('label', {}, label, control);
}
function watch(id) {
  const video = el('video', { controls: '', playsinline: '', preload: 'metadata', src: '/api/exams/' + id + '/media' });
  video.append(el('track', { kind: 'captions', src: '/api/exams/' + id + '/captions', srclang: 'en', label: 'English' }));
  return video;
}
async function login() {
  account.replaceChildren();
  const config = await api('/config');
  const username = el('input', { autocomplete: 'username', required: '', maxlength: 80 });
  const password = el('input', { type: 'password', autocomplete: 'current-password', required: '', maxlength: 256 });
  async function signIn(id, pass) {
    user = await api('/login', { username: id, password: pass });
    await dashboard();
  }
  const submit = el('button', {}, 'Sign in');
  const form = el('form', { class: 'card login', onsubmit: async event => {
    event.preventDefault();
    submit.disabled = true;
    try { await signIn(username.value, password.value); } catch (error) { message(error.message); }
    finally { submit.disabled = false; }
  } }, el('h2', {}, 'Sign in to VideoLock'), field('Username', username), field('Password', password), el('div', { class: 'form-actions' }, submit));
  const demoActions = config.demo ? el('section', { class: 'demo-actions' }, el('h2', {}, 'Try the demo'),
    action('Explore professor workspace', () => signIn('professor', 'videolock-demo'), true),
    action('Take the sample exam', () => signIn('student', 'videolock-demo'), true)) : null;
  const visual = el('div', { class: 'login-visual', 'aria-hidden': 'true' },
    el('div', { class: 'visual-frame' }, el('span', { class: 'visual-play' }),
      el('div', { class: 'visual-track' }, el('span'), el('i'), el('i'))));
  show(el('div', { class: 'login-layout' },
    el('section', { class: 'login-hero' },
      heading('VIDEO ASSESSMENTS', 'The exam is in the video.', 'Create a video assessment or pick up where you left off.'),
      visual),
    el('div', { class: 'login-side' }, form, demoActions)));
}
async function dashboard() {
  const exams = await api('/exams');
  const professor = user.role === 'professor';
  account.replaceChildren(el('div', { class: 'actions' }, el('span', { class: 'tag' }, user.id),
    action('Sign out', async () => { await api('/logout', {}); await login(); }, true)));
  const cards = exams.map(exam => {
    const status = professor ? exam.published ? 'Published' : 'Draft' :
      exam.attempt?.submitted ? 'Submitted' : exam.attempt ? 'In progress' : 'Assigned';
    return el('article', { class: 'card exam-card' },
      el('div', { class: 'exam-card-top' }, el('span', { class: 'exam-icon', 'aria-hidden': 'true' }),
        el('span', { class: 'exam-status', 'data-status': status }, status)),
      el('h2', {}, exam.title),
      el('p', { class: 'muted' }, `${exam.count} questions · ${Math.ceil(exam.duration)} seconds of video`),
      el('div', { class: 'exam-card-actions' }, professor ? action('Manage exam', () => manage(exam), true)
        : action(exam.attempt?.submitted ? 'View results' : exam.attempt ? 'Resume exam' : 'Open exam', () => studentIntro(exam))));
  });
  show(el('div', { class: 'row workspace-heading' }, heading(professor ? 'PROFESSOR WORKSPACE' : 'STUDENT WORKSPACE',
    professor ? 'Exams' : 'Your assessments',
    professor ? 'Create, preview, and publish video assessments.' : 'Open an assigned exam to begin or continue.'),
  professor ? action('Create exam', author) : null),
  cards.length ? el('div', { class: 'exam-list' }, ...cards)
    : el('p', { class: 'card muted empty' }, 'There are no exams here yet.'));
}
function author(exam, spec) {
  const title = el('input', { required: '', maxlength: 120 });
  const description = el('textarea', { maxlength: 4000, placeholder: 'Context and transcript for students' });
  const video = el('input', { type: 'file', accept: 'video/mp4,.mp4', required: '' });
  const captions = el('input', { type: 'file', accept: '.vtt,text/vtt', required: '' });
  title.value = spec?.title ?? '';
  description.value = spec?.description ?? '';
  const markers = el('div');
  function add(existing) {
    const fields = el('fieldset');
    const at = el('input', { type: 'number', min: '0.1', step: '0.1', required: '' });
    const seconds = el('input', { type: 'number', min: 5, max: 900, value: 30, required: '' });
    const prompt = el('input', { required: '', maxlength: 1000 });
    const type = el('select', {}, el('option', { value: 'choice' }, 'Multiple choice'), el('option', { value: 'timestamp' }, 'Timestamp'));
    const options = el('textarea', { placeholder: 'Enter one choice per line', required: '' });
    const correct = el('input', { type: 'number', min: 1, step: 1, required: '' });
    const tolerance = el('input', { type: 'number', min: '0.1', max: 30, step: '0.1', value: 1 });
    const correctLabel = field('Correct choice number (starting at 1)', correct);
    const optionsLabel = field('Choices', options);
    const toleranceLabel = field('Tolerance in seconds', tolerance);
    toleranceLabel.hidden = true;
    if (existing) {
      at.value = existing.at;
      seconds.value = existing.seconds;
      prompt.value = existing.prompt;
      type.value = existing.type;
      options.value = (existing.options || []).join('\n');
      correct.value = existing.correct + (existing.type === 'choice' ? 1 : 0);
      tolerance.value = existing.tolerance ?? 1;
    }
    type.addEventListener('change', () => {
      const choice = type.value === 'choice';
      optionsLabel.hidden = !choice;
      options.required = choice;
      toleranceLabel.hidden = choice;
      correct.min = choice ? '1' : '0';
      correct.step = choice ? '1' : '0.1';
      correctLabel.firstChild.textContent = choice ? 'Correct choice number (starting at 1)' : 'Correct timestamp in seconds';
    });
    type.dispatchEvent(new Event('change'));
    fields.append(el('legend', {}, 'Timeline question'), field('Marker time in seconds', at), field('Answer duration in seconds', seconds), field('Prompt', prompt),
      field('Question type', type), optionsLabel, correctLabel, toleranceLabel,
      el('div', { class: 'form-actions' }, action('Remove question', () => fields.remove(), true)));
    fields.question = () => ({ at: Number(at.value), seconds: Number(seconds.value), prompt: prompt.value, type: type.value,
      options: options.value.split('\n').map(o => o.trim()).filter(Boolean), correct: Number(correct.value) - (type.value === 'choice' ? 1 : 0),
      tolerance: Number(tolerance.value) });
    markers.append(fields);
  }
  if (spec) spec.questions.forEach(add);
  else add();
  let upload;
  video.addEventListener('change', () => { upload = null; });
  const save = el('button', {}, 'Save draft');
  const form = el('form', { class: 'editor-layout', onsubmit: async event => {
    event.preventDefault();
    save.disabled = true;
    try {
      const questions = [...markers.children].map(marker => marker.question()).sort((a, b) => a.at - b.at);
      if (!questions.length) throw new Error('Add at least one question');
      const captionFile = captions.files[0];
      if (captionFile?.size > 65_536) throw new Error('Captions can be up to 64 KB');
      const input = { title: title.value, description: description.value, questions,
        captions: captionFile ? await captionFile.text() : spec?.captions };
      if (!spec) {
        const file = video.files[0];
        if (file.size > 50 * 1024 * 1024) throw new Error('MP4 files can be up to 50 MB');
        upload ??= await api('/uploads', file);
        input.media = upload.id;
      }
      const created = await api(spec ? '/exams/' + exam.id + '/draft' : '/exams', input);
      await manage({ ...created, title: title.value });
    } catch (error) { message(error.message); } finally { save.disabled = false; }
  } }, el('section', { class: 'card' }, el('h2', {}, 'Exam details'),
    field('Exam title', title), field('Student instructions and transcript', description),
    spec ? null : field('H.264 MP4 video', video), spec ? null : field('WebVTT captions', captions)),
  el('section', { class: 'card' }, el('h2', {}, 'Timeline questions'), markers,
    el('div', { class: 'actions form-actions' }, action('Add question', () => add(), true), save)));
  show(heading('AUTHORING STUDIO', spec ? exam.published ? 'Create a revision' : 'Edit draft' : 'Create an exam'), el('p', {}, action('Back to exams', dashboard, true)), form);
}
async function manage(exam) {
  const spec = await api('/exams/' + exam.id + '/preview');
  const results = await api('/exams/' + exam.id + '/results');
  const student = el('input', { required: '', placeholder: 'Student username' });
  const multiplier = el('input', { type: 'number', min: 1, max: 4, step: '.1', value: 1, required: '' });
  const enrollButton = el('button', {}, 'Assign student');
  const assign = el('form', { class: 'card', onsubmit: async event => {
    event.preventDefault();
    enrollButton.disabled = true;
    try {
      await api('/exams/' + exam.id + '/enroll', { student: student.value, multiplier: Number(multiplier.value) });
      message('Student assigned');
    } catch (error) { message(error.message); } finally { enrollButton.disabled = false; }
  } }, el('h2', {}, 'Student access'), field('Username', student), field('Time multiplier', multiplier), el('div', { class: 'form-actions' }, enrollButton));
  show(heading(exam.published ? 'PUBLISHED EXAM' : 'DRAFT PREVIEW', spec.title),
    el('p', { class: 'actions' }, action('Back to exams', dashboard, true), action(exam.published ? 'Create revision' : 'Edit draft', () => author(exam, spec), true), exam.published ? null : action('Publish exam', async () => {
      await api('/exams/' + exam.id + '/publish', {});
      await manage({ ...exam, published: true });
    })),
    el('div', { class: 'grid' }, el('section', { class: 'card media-card' }, watch(exam.id),
      el('h2', {}, 'Timeline'), ...spec.questions.map(q => el('details', {}, el('summary', {}, `${q.at}s · ${q.prompt}`),
        el('p', {}, `Answer: ${q.type === 'choice' ? q.options[q.correct] : q.correct + 's'} · ${q.seconds}s to respond`)))),
      el('div', {}, assign, el('section', { class: 'card' }, el('h2', {}, 'Results'),
        results.length ? el('table', {}, el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'Student'), el('th', { scope: 'col' }, 'Score'))),
          el('tbody', {}, ...results.map(result => el('tr', {}, el('td', {}, result.student), el('td', {},
            result.submitted ? `${result.correct}/${spec.questions.length}` : 'In progress'))))) : el('p', { class: 'muted' }, 'No attempts yet.')))));
}
function studentIntro(exam) {
  if (exam.attempt?.submitted) return take(exam);
  show(heading('SELF-PACED EXAM', exam.title, `${exam.count} questions · ${Math.ceil(exam.duration)} seconds of video`),
    el('section', { class: 'card exam-brief' }, el('h2', {}, 'Before you begin'),
      el('p', {}, 'The video pauses at each question. The answer timer continues if you disconnect. Once locked, an answer cannot be changed.'),
      el('p', {}, 'VideoLock records playback progress and answer events. This workspace does not use a camera or microphone.'),
      exam.description ? el('details', {}, el('summary', {}, 'Instructions and transcript'), el('pre', {}, exam.description)) : null,
      el('div', { class: 'actions' }, action(exam.attempt ? 'Resume attempt' : 'Start attempt', () => take(exam)), action('Back', dashboard, true))));
}

async function take(exam) {
  const attempt = await api('/exams/' + exam.id + '/attempt', {});
  const path = '/attempts/' + attempt.id + '/';
  const initial = await api(path + 'state');
  const video = watch(exam.id);
  const controls = el('div', { class: 'card attempt-controls' });
  const clock = el('p', { class: 'timer' });
  const status = el('p', { class: 'muted', role: 'status' });
  const meter = el('progress', { value: 0, max: initial.total, 'aria-label': 'Questions completed' });
  let snapshot = initial;
  let offset = initial.now - Date.now();
  let possibleEnd = 0;
  let lastTick = performance.now();
  let busy = false;
  let stopped = false;
  let screen = '';
  let nextAck = 0;
  let forceSync = false;
  let connected = true;
  function apply(update) {
    if (stopped) return;
    snapshot = update;
    offset = update.now - Date.now();
    meter.value = update.answered;
    const question = update.question;
    if (question || update.ready || update.submitted) video.pause();
    if (question && Math.abs(video.currentTime - question.at) > 0.15) {
      possibleEnd = question.at;
      video.currentTime = question.at;
    }
    const key = question ? String(question.id) : update.submitted ? 'result' : update.ready ? 'ready' : 'playing';
    if (key === screen) return;
    screen = key;
    controls.classList.toggle('question', Boolean(question));
    controls.classList.toggle('result', update.submitted);
    if (update.submitted) {
      controls.replaceChildren(el('p', { class: 'eyebrow' }, 'SUBMITTED'), el('h2', {}, `${update.score} of ${update.total} correct`),
        el('p', { class: 'muted' }, 'Download the signed event history for your attempt.'),
        action('Download receipts', async () => {
          const bundle = await api(path + 'receipts');
          const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
          const download = el('a', { href: url, download: 'videolock-receipts.json' });
          download.click();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
        }));
    } else if (question) {
      const fields = el('fieldset', {}, el('legend', {}, question.prompt));
      const button = el('button', {}, 'Lock answer');
      const timestamp = el('input', { type: 'number', min: 0, max: question.at, step: '0.1', required: '' });
      if (question.type === 'timestamp') {
        const selectedTime = el('input', { type: 'range', min: 0, max: question.at, step: '0.1', value: question.at });
        selectedTime.addEventListener('input', () => { video.currentTime = Number(selectedTime.value); });
        fields.append(field('Review footage up to the question marker', selectedTime),
          action('Use displayed timestamp', () => { timestamp.value = video.currentTime.toFixed(1); }, true),
          field('Timestamp in seconds', timestamp));
      } else {
        for (const [index, option] of question.options.entries()) {
          fields.append(el('label', { class: 'option' }, el('input', { name: 'response', type: 'radio', value: index, required: '' }), option));
        }
      }
      const form = el('form', { onsubmit: async event => {
        event.preventDefault();
        if (busy) return message('Syncing. Try locking your answer again.');
        button.disabled = true;
        try {
          const response = question.type === 'timestamp' ? Number(timestamp.value) : Number(new FormData(form).get('response'));
          await request('answer', { question: question.id, response });
          message('Answer locked and signed');
        } catch (error) { message(error.message); } finally { button.disabled = false; }
      } }, fields, button);
      controls.replaceChildren(el('p', { class: 'eyebrow' }, `QUESTION ${update.answered + 1} OF ${update.total}`), clock, form);
      fields.querySelector('input')?.focus();
      nextAck = 0;
    } else if (update.ready) {
      controls.replaceChildren(el('h2', {}, 'Ready to submit'),
        action('Submit exam', () => request('submit', {})));
    } else {
      controls.replaceChildren(el('h2', {}, 'Video playback'), el('p', { class: 'muted' }, 'Questions open as you reach their markers.'),
        action('Play video', () => video.play()));
    }
  }
  async function request(operation, input) {
    busy = true;
    try {
      const result = await api(path + operation, input);
      connected = true;
      status.textContent = '';
      apply(result);
      return result;
    } catch (error) {
      if (error.state) apply(error.state);
      if (!error.status) {
        connected = false;
        status.textContent = 'Connection interrupted. The server clock continues.';
        video.pause();
      }
      throw error;
    } finally { busy = false; }
  }
  async function tick() {
    if (busy || stopped || snapshot.submitted) return;
    const now = performance.now();
    try {
      if (snapshot.question) {
        const remaining = Math.max(0, Math.ceil((snapshot.deadline - Date.now() - offset) / 1000));
        clock.textContent = remaining + ' seconds remaining';
        if (!snapshot.question.acknowledged && now >= nextAck && remaining > 0) {
          nextAck = now + 1000;
          await request('ack', { question: snapshot.question.id });
        } else if (remaining === 0 && now - lastTick >= 750) {
          lastTick = now;
          await request('state');
        }
      } else if (!snapshot.ready && now - lastTick >= 650 &&
        (forceSync || !connected || !video.paused || video.currentTime > snapshot.position + 0.04)) {
        lastTick = now;
        forceSync = false;
        const position = video.ended ? exam.duration : video.currentTime;
        try {
          await request('heartbeat', { seq: snapshot.sequence + 1, position });
        } catch (error) {
          if (error.status === 409) await request('state');
          else throw error;
        }
      }
    } catch (error) {
      if (error.status === 401) {
        message('Sign in again to resume your attempt.');
        await login();
      } else if (error.status) message(error.message);
    }
  }
  video.addEventListener('loadedmetadata', () => {
    possibleEnd = snapshot.position;
    video.currentTime = snapshot.position;
  });
  video.addEventListener('timeupdate', () => {
    if (!video.seeking && !snapshot.question) possibleEnd = Math.max(possibleEnd, Math.min(video.currentTime, snapshot.position + 2));
  });
  video.addEventListener('seeking', () => {
    const max = snapshot.question?.at ?? Math.max(snapshot.position, possibleEnd);
    if (!snapshot.submitted && video.currentTime > max + 0.12) video.currentTime = max;
  });
  video.addEventListener('play', () => { if (snapshot.question || snapshot.submitted || snapshot.ready) video.pause(); });
  video.addEventListener('ratechange', () => { if (video.playbackRate > 1) video.playbackRate = 1; });
  video.addEventListener('ended', () => { forceSync = true; });
  video.addEventListener('error', () => { status.textContent = 'The video could not be loaded. Return to the exam list and resume.'; });
  show(heading('EXAM ATTEMPT', exam.title), el('p', {}, action('Back to assessments', dashboard, true)),
    el('div', { class: 'grid' }, el('section', { class: 'card media-card' }, video, status,
      exam.description ? el('details', {}, el('summary', {}, 'Instructions and transcript'), el('pre', {}, exam.description)) : null),
    el('div', {}, el('section', { class: 'card progress-card' }, el('h2', {}, 'Question progress'), meter), controls)));
  apply(initial);
  const timer = setInterval(tick, 250);
  cleanup = () => { stopped = true; clearInterval(timer); video.pause(); };
}
try {
  user = await api('/me');
  await dashboard();
} catch (error) {
  if (error.status === 401) await login();
  else show(heading('VIDEOLOCK', 'Workspace unavailable', error.message));
}
