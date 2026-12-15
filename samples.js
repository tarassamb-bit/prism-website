// Preselected moments, manually timed against the original audio. No account, project storage or AI calls.
// Times in the cues and camera paths are relative to the small, local excerpt (including its trim handles).
export const samples = {
  podcast: {
    id: 'podcast', label: 'Podcast', language: 'en', videoType: 'podcast',
    title: 'What brings 170,000 people to town?', why: 'One short question sets up a joke. The crop switches between the host and guest as they answer.',
    work: 'DTNS LABS Interview - Richard Kowalski, Consumer Electronics Association', author: 'Daily Tech News Show',
    source: 'https://commons.wikimedia.org/wiki/File:DTNS_LABS_Interview_-_Richard_Kowalski%2C_Consumer_Electronics_Association.webm',
    license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    original: 666.4, offset: 17.8, length: 11.6, start: 1.03, end: 10.74, style: 'podcast',
    path: [[0, 1], [2.54, .49, true], [7.6, 1, true], [9.77, .49, true]],
    cues: [
      [1.14, 2.43, 'What brings you into town?', [1.14, 1.34, 1.63, 1.79, 2.05]],
      [2.61, 3.23, '[laughter]'],
      [3.42, 4.99, 'Well, there’s this event.', [3.42, 3.73, 4.03, 4.55]],
      [5, 6.65, 'About 170,000 people come.', [5, 5.21, 6.02, 6.34]],
      [6.69, 7.16, 'Yeah.'],
      [7.73, 9.02, 'I seem to have noticed them', [7.73, 7.82, 8.04, 8.13, 8.25, 8.77]],
      [9.02, 9.83, 'wandering around.', [9.02, 9.48]],
      [9.83, 10.74, 'Yeah, there’s a few people here.', [9.83, 10.02, 10.12, 10.19, 10.34, 10.57]],
    ],
  },
  gameplay: {
    id: 'gameplay', label: 'Gaming', language: 'en', videoType: 'gaming',
    title: 'The virtual xylophone', why: 'The joke starts with a new kind of musician and ends with the players laughing.',
    work: 'Fantastic Contraption - Alexandra the Unicorn', author: 'Sarah Northway',
    source: 'https://commons.wikimedia.org/wiki/File:Fantastic_Contraption_-_Alexandra_the_Unicorn.webm',
    license: 'CC BY-SA 3.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
    original: 225.16, offset: 18.7, length: 11.5, start: 0.73, end: 10.74, style: 'highlightBox',
    path: [[0, .74], [1.32, .88], [2.4, .71], [4.1, .61], [8, .61], [10.5, .52], [11.5, .57]],
    cues: [
      [.87, 2.12, 'I just love the idea', [.87, 1, 1.21, 1.55, 1.67]],
      [2.12, 3.65, 'of the xylophone hipsters.', [2.12, 2.24, 2.35, 3.07]],
      [5.1, 6.43, 'Like, I only play', [5.1, 5.34, 5.54, 6.03]],
      [6.43, 7.72, 'virtual xylophones', [6.43, 6.91]],
      [7.82, 9.16, 'that I create.', [7.82, 8.11, 8.41]],
      [9.18, 10.66, '[laughter]'],
    ],
  },
  explainer: {
    id: 'explainer', label: 'Ukrainian', language: 'uk', videoType: 'informational',
    title: 'Can anyone edit Wikipedia?', why: 'A familiar claim about Wikipedia gets a surprising qualification in the very next sentence.',
    work: 'Can you trust Wikipedia – Wikimedia Ukraine 2024 video tutorial',
    author: 'Wikimedia Ukraine', people: 'Anton Protsiuk, Viktor Chornomyz, Oleksandr Kotliar',
    source: 'https://commons.wikimedia.org/wiki/File:Can_you_trust_Wikipedia_%E2%80%93_Wikimedia_Ukraine_2024_video_tutorial.webm',
    license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    music: 'Twin Musicom', musicLicense: 'https://creativecommons.org/licenses/by/4.0/',
    original: 185.71, offset: 16.88, length: 12.6, start: .57, end: 11.83, style: 'viral',
    path: [[0, .61], [11.2, .61], [11.33, .58, true]],
    cues: [
      [.71, 1.87, 'Вікіпедія — це відкрита', [.71, 1.33, 1.53]],
      [1.87, 2.97, 'онлайнова енциклопедія,', [1.87, 2.25]],
      [2.97, 4.9, 'де технічно будь-хто може', [2.97, 3.22, 3.86, 4.45]],
      [4.9, 6.64, 'відредагувати майже будь-яку статтю.', [4.9, 5.55, 5.89, 6.27]],
      [7.13, 8.58, 'Але це не означає,', [7.13, 7.45, 7.66, 7.88]],
      [8.58, 9.52, 'що будь-хто може', [8.58, 8.76, 9.24]],
      [9.52, 11.57, 'написати тут усе, що захочеться.', [9.52, 9.95, 10.16, 10.49, 10.73]],
    ],
  },
};

export function initialEdit(sample) {
  return { start: sample.start, end: sample.end, style: sample.style, position: 'bottom', framing: 'follow',
    pan: .5, captions: sample.cues.map((cue) => cue[2]) };
}

// Clipping a cue at a trim boundary must not recalculate every word's original time.
export function sampleSegment(sample, edit) {
  const { start, end } = edit;
  const captions = [], speechWords = [];
  sample.cues.forEach(([from, to, original, starts], i) => {
    const text = edit.captions[i].trim();
    if (!text || to <= start || from >= end) return;
    captions.push({ start: from - start, duration: to - from, text });
    if (text === original && starts) {
      // The spaced dash belongs to the preceding word, with no spoken timestamp of its own.
      text.split(/\s+(?!—)/u).forEach((word, j) => {
        speechWords.push({ text: word, start: starts[j] - start, duration: (starts[j + 1] ?? to) - starts[j] });
      });
    }
  });
  return {
    start, duration: end - start, videoType: sample.videoType, captionStyle: edit.style,
    captionPosition: edit.position, captionSize: 'large', captionsHidden: edit.style === 'off', captions, speechWords,
    cropZoom: 1, cropPosition: edit.pan, fitToFrame: edit.framing === 'fit',
    cropKeyframes: edit.framing === 'follow'
      ? sample.path.map(([time, position, isSceneCut]) => ({ time: time - start, position, isSceneCut }))
      : null,
  };
}

export const sampleUrl = (sample, ext) => '/assets/samples/' + sample.id + '.' + ext;
export const sourceClock = (time) => Math.floor(time / 60) + ':' + String(Math.floor(time % 60)).padStart(2, '0');
export function attribution(sample) {
  const names = [sample.author, sample.people].filter(Boolean).join(', ');
  const music = sample.music ? ' Music by ' + sample.music + ' (CC BY 4.0, ' + sample.musicLicense + ').' : '';
  return sample.work + ' — ' + names + '. ' + sample.source + ' • ' + sample.license + ' ' + sample.licenseUrl + '.' +
    music + ' Excerpt resized, reframed and captioned with Relio Clips. Adaptation under ' + sample.license + '.';
}
