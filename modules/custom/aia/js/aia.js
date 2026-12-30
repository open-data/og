(function (Drupal, once, drupalSettings) {
  'use strict';

  const storageKey = 'aia-eia-progress-v1';
  const restoreGuardKey = 'aia-eia-restore-pending';
  const maximumPayloadSize = 2000000;
  const conditionalDelay = 120;
  let conditionalTimer;
  let conditionalTarget;
  let translationSaveTimer;
  let translationSavePending = false;
  let translationSaveButton;

  function storageGet(type, key) {
    try {
      return window[type].getItem(key);
    }
    catch (error) {
      return null;
    }
  }

  function storageSet(type, key, value) {
    try {
      window[type].setItem(key, value);
    }
    catch (error) {
      // Server-side Form API persistence remains available.
    }
  }

  function storageRemove(type, key) {
    try {
      window[type].removeItem(key);
    }
    catch (error) {
      // Nothing to clear when browser storage is unavailable.
    }
  }

  function splitCondition(expression, operator) {
    const parts = [];
    const needle = ` ${operator} `;
    let start = 0;
    let depth = 0;
    let quote = null;
    for (let index = 0; index < expression.length; index++) {
      const character = expression[index];
      if (quote) {
        if (character === quote && expression[index - 1] !== '\\') {
          quote = null;
        }
        continue;
      }
      if (character === '"' || character === "'") {
        quote = character;
      }
      else if (character === '(') {
        depth++;
      }
      else if (character === ')') {
        depth--;
      }
      else if (
        depth === 0 &&
        expression.slice(index, index + needle.length).toLowerCase() === needle
      ) {
        parts.push(expression.slice(start, index).trim());
        index += needle.length - 1;
        start = index + 1;
      }
    }
    if (!parts.length) {
      return [expression];
    }
    parts.push(expression.slice(start).trim());
    return parts;
  }

  function stripConditionParentheses(expression) {
    let result = expression.trim();
    while (result.startsWith('(') && result.endsWith(')')) {
      let depth = 0;
      let wrapped = true;
      for (let index = 0; index < result.length; index++) {
        depth += result[index] === '(' ? 1 : result[index] === ')' ? -1 : 0;
        if (depth === 0 && index < result.length - 1) {
          wrapped = false;
          break;
        }
      }
      if (!wrapped || depth !== 0) {
        break;
      }
      result = result.slice(1, -1).trim();
    }
    return result;
  }

  function parseConditionLiteral(literal) {
    const value = literal.trim();
    if (value.startsWith('[') && value.endsWith(']')) {
      try {
        const decoded = JSON.parse(value);
        if (Array.isArray(decoded) && decoded.length) {
          return String(decoded[0]);
        }
      }
      catch (error) {
        return value;
      }
    }
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      return value.slice(1, -1);
    }
    return value;
  }

  function conditionMatches(expression, answers) {
    const normalized = stripConditionParentheses(String(expression || ''));
    if (!normalized) {
      return true;
    }
    const orParts = splitCondition(normalized, 'or');
    if (orParts.length > 1) {
      return orParts.some((part) => conditionMatches(part, answers));
    }
    const andParts = splitCondition(normalized, 'and');
    if (andParts.length > 1) {
      return andParts.every((part) => conditionMatches(part, answers));
    }
    const match = normalized.match(/^\{([A-Za-z0-9_-]+)\}\s*(=|!=|contains)\s*(.+)$/i);
    if (!match) {
      return false;
    }
    const actual = answers[match[1]];
    const expected = parseConditionLiteral(match[3]);
    if (match[2].toLowerCase() === 'contains') {
      return Array.isArray(actual)
        ? actual.includes(expected)
        : typeof actual === 'string' && actual.includes(expected);
    }
    const equal = Array.isArray(actual)
      ? actual.includes(expected)
      : String(actual ?? '') === String(expected);
    return match[2] === '!=' ? !equal : equal;
  }

  function normalizeVisibleState(state) {
    const visibility = drupalSettings.aia && drupalSettings.aia.scoring
      ? drupalSettings.aia.scoring.visibility || {}
      : {};
    let changed;
    do {
      changed = false;
      Object.entries(visibility).forEach(([name, conditions]) => {
        if (
          Object.prototype.hasOwnProperty.call(state.data, name) &&
          conditions.some((condition) => !conditionMatches(condition, state.data))
        ) {
          delete state.data[name];
          changed = true;
        }
      });
    } while (changed);
    return state;
  }

  function mirrorForm(form) {
    const state = JSON.parse(JSON.stringify(drupalSettings.aia.state));
    if (!state.data || Array.isArray(state.data)) {
      state.data = Object.assign({}, state.data || {});
    }
    const ignored = new Set([
      'form_build_id',
      'form_token',
      'form_id',
      'op',
      'jump_page',
      'client_restore_payload',
    ]);
    const checkboxValues = {};
    form.querySelectorAll('input[type="checkbox"][name]').forEach((checkbox) => {
      const checkboxName = checkbox.name.match(/^(.+)\[[^\]]+\]$/);
      if (checkboxName) {
        delete state.data[checkboxName[1]];
        checkboxValues[checkboxName[1]] = [];
      }
    });
    new FormData(form).forEach((value, name) => {
      if (ignored.has(name) || value instanceof File || value === '0') {
        return;
      }
      const checkboxName = name.match(/^(.+)\[[^\]]+\]$/);
      if (checkboxName) {
        checkboxValues[checkboxName[1]] ||= [];
        checkboxValues[checkboxName[1]].push(value);
      }
      else {
        state.data[name] = value;
      }
    });
    Object.assign(state.data, checkboxValues);
    normalizeVisibleState(state);
    state.completed = false;
    state.interfaceLanguage = /^\/eia(?:\/|$)/.test(window.location.pathname)
      || /^\/(?:en|fr)\/eia(?:\/|$)/.test(window.location.pathname)
      ? 'fr'
      : 'en';
    state.baseRevision = Number(state.baseRevision ?? state.updatedAt ?? 0);
    state.dirty = true;
    state.updatedAt = Math.max(Date.now(), Number(state.updatedAt || 0) + 1);
    drupalSettings.aia.state = state;
    storageSet('localStorage', storageKey, JSON.stringify(state));
    return state;
  }

  function updateScore(state) {
    const config = drupalSettings.aia && drupalSettings.aia.scoring;
    if (!config || !config.questions) {
      return;
    }
    normalizeVisibleState(state);
    let raw = 0;
    let mitigation = 0;
    Object.entries(config.questions).forEach(([name, question]) => {
      const selected = Array.isArray(state.data[name])
        ? state.data[name]
        : [state.data[name]];
      const value = selected.reduce(
        (total, item) => total + Number(question.values[String(item)] || 0),
        0,
      );
      if (Number(question.type) === 2) {
        raw += value;
      }
      else if (Number(question.type) === 3) {
        mitigation += value;
      }
    });
    const maximumRaw = Number(config.maximumRaw || 0);
    const maximumMitigation = Number(config.maximumMitigation || 0);
    const total = mitigation >= 0.8 * (maximumMitigation / 2)
      ? Math.round(0.85 * raw)
      : raw;
    const level = total <= maximumRaw * 0.25
      ? 1
      : total <= maximumRaw * 0.5
        ? 2
        : total <= maximumRaw * 0.75 ? 3 : 4;
    Object.entries({raw, mitigation, total, level}).forEach(([key, value]) => {
      document.querySelectorAll(`[data-aia-score="${key}"]`).forEach((item) => {
        item.textContent = String(value);
      });
    });
    document.querySelectorAll('.aia-current-score').forEach((scoreBar) => {
      Array.from(scoreBar.classList)
        .filter((name) => name.startsWith('aia-current-score--level-'))
        .forEach((name) => scoreBar.classList.remove(name));
      scoreBar.classList.add(`aia-current-score--level-${level}`);
    });
  }

  function queueConditionalRebuild(target) {
    if (!target.matches('select[data-drupal-selector], input[type="radio"][data-drupal-selector], input[type="checkbox"][data-drupal-selector]')) {
      return;
    }
    conditionalTarget = target;
    window.clearTimeout(conditionalTimer);
    conditionalTimer = window.setTimeout(flushConditionalRebuild, conditionalDelay);
  }

  function ajaxIsBusy() {
    const instances = Drupal.ajax && Drupal.ajax.instances
      ? Drupal.ajax.instances
      : [];
    return Object.values(instances).some((instance) => instance && instance.ajaxing);
  }

  function lockConditionalWrapper(wrapper) {
    window.setTimeout(() => {
      if (!wrapper || !wrapper.isConnected) {
        return;
      }
      wrapper.inert = true;
      wrapper.setAttribute('aria-busy', 'true');
      const release = () => {
        if (!wrapper.isConnected) {
          return;
        }
        if (ajaxIsBusy()) {
          window.setTimeout(release, 30);
          return;
        }
        wrapper.inert = false;
        wrapper.removeAttribute('aria-busy');
      };
      window.setTimeout(release, 30);
    }, 0);
  }

  function flushConditionalRebuild() {
    if (ajaxIsBusy()) {
      conditionalTimer = window.setTimeout(flushConditionalRebuild, 30);
      return;
    }
    const target = conditionalTarget;
    conditionalTarget = null;
    const liveTarget = target && target.isConnected
      ? target
      : target && target.name
        ? document.getElementsByName(target.name)[0]
        : null;
    if (liveTarget) {
      liveTarget.dispatchEvent(new CustomEvent('aia:conditional-change', {bubbles: true}));
      lockConditionalWrapper(liveTarget.closest('#aia-form-wrapper'));
    }
  }

  function flushTranslationSave() {
    window.clearTimeout(translationSaveTimer);
    translationSaveTimer = null;
    if (!translationSaveButton || !translationSaveButton.isConnected) {
      translationSavePending = false;
      return;
    }
    if (ajaxIsBusy()) {
      translationSavePending = true;
      translationSaveTimer = window.setTimeout(flushTranslationSave, 30);
      return;
    }
    translationSavePending = false;
    translationSaveButton.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      button: 0,
    }));
  }

  function queueTranslationSave(button, immediate = false) {
    translationSaveButton = button;
    translationSavePending = true;
    window.clearTimeout(translationSaveTimer);
    translationSaveTimer = window.setTimeout(
      flushTranslationSave,
      immediate ? 0 : 250,
    );
  }

  function navigateWhenAjaxSettles(link, startedAt = Date.now()) {
    if (translationSavePending || translationSaveTimer) {
      flushTranslationSave();
    }
    if (ajaxIsBusy() && Date.now() - startedAt < 10000) {
      window.setTimeout(() => navigateWhenAjaxSettles(link, startedAt), 30);
      return;
    }
    window.location.assign(link.href);
  }

  function parseSavedState(value) {
    if (!value || value.length > maximumPayloadSize) {
      return null;
    }
    try {
      const state = JSON.parse(value);
      return state && typeof state === 'object' && state.data &&
        typeof state.data === 'object' && !Array.isArray(state.data)
        ? state
        : null;
    }
    catch (error) {
      return null;
    }
  }

  function hasAnswers(state) {
    return !!(state && state.data && typeof state.data === 'object' &&
      Object.keys(state.data).length);
  }

  function shouldRestoreBrowserProgress(currentState, savedState) {
    if (!drupalSettings.aia || !drupalSettings.aia.allowRestore) {
      return false;
    }
    if (!savedState || !hasAnswers(savedState)) {
      return false;
    }
    if (savedState.dirty !== true) {
      return !hasAnswers(currentState);
    }
    const currentRevision = Number(currentState.baseRevision ?? currentState.updatedAt ?? 0);
    const savedBaseRevision = Number(savedState.baseRevision ?? 0);
    return currentRevision === 0 || savedBaseRevision === currentRevision;
  }

  Drupal.behaviors.aiaActions = {
    attach(context) {
      once('aia-browser-state', '#aia-assessment-form', context).forEach((form) => {
        const currentState = drupalSettings.aia.state;
        if (!currentState.data || Array.isArray(currentState.data)) {
          currentState.data = Object.assign({}, currentState.data || {});
        }
        currentState.baseRevision = Number(
          currentState.baseRevision ?? currentState.updatedAt ?? 0,
        );
        currentState.dirty = false;
        normalizeVisibleState(currentState);
        const savedValue = storageGet('localStorage', storageKey);
        const savedState = parseSavedState(savedValue);
        const restorePending = storageGet('sessionStorage', restoreGuardKey);

        if (restorePending) {
          storageRemove('sessionStorage', restoreGuardKey);
          const restoredLanguage = savedState && savedState.interfaceLanguage;
          currentState.interfaceLanguage = restoredLanguage || document.documentElement.lang;
          storageSet('localStorage', storageKey, JSON.stringify(currentState));
          if (restoredLanguage === 'fr' && /^\/aia(?:\/|$)/.test(window.location.pathname)) {
            window.location.replace(window.location.pathname.replace(/^\/aia/, '/eia'));
            return;
          }
          if (restoredLanguage === 'en' && /^\/eia(?:\/|$)/.test(window.location.pathname)) {
            window.location.replace(window.location.pathname.replace(/^\/eia/, '/aia'));
            return;
          }
        }
        else if (savedValue && !savedState) {
          storageRemove('localStorage', storageKey);
          storageSet('localStorage', storageKey, JSON.stringify(currentState));
        }
        else if (shouldRestoreBrowserProgress(currentState, savedState)) {
          const payload = form.querySelector('[data-aia-restore-payload]');
          const submit = form.querySelector('[data-aia-restore-submit]');
          if (payload && submit) {
            storageSet('sessionStorage', restoreGuardKey, '1');
            payload.value = savedValue;
            submit.click();
            return;
          }
        }
        else if (hasAnswers(currentState) || !hasAnswers(savedState)) {
          storageSet('localStorage', storageKey, JSON.stringify(currentState));
        }

        const snapshot = () => {
          const state = mirrorForm(form);
          updateScore(state);
          return state;
        };
        form.addEventListener('input', snapshot);
        form.addEventListener('change', (event) => {
          snapshot();
          queueConditionalRebuild(event.target);
        });
        form.addEventListener('submit', (event) => {
          window.clearTimeout(conditionalTimer);
          if (event.submitter && event.submitter.matches('[data-aia-reset]')) {
            return;
          }
          snapshot();
        }, true);
        window.addEventListener('pagehide', () => {
          window.clearTimeout(conditionalTimer);
        });
        updateScore(currentState);
      });

      once('aia-import', '[data-aia-import-submit]', context).forEach((submit) => {
        const form = submit.closest('form');
        const input = form && form.querySelector('input[type="file"]');
        if (input) {
          input.addEventListener('change', () => {
            if (input.files && input.files.length) {
              submit.click();
            }
          });
        }
      });

      once('aia-jump', '[data-aia-jump-submit]', context).forEach((submit) => {
        const form = submit.closest('form');
        const select = form && form.querySelector('[name="jump_page"]');
        if (select) {
          select.addEventListener('change', () => {
            if (select.value !== '') {
              submit.click();
            }
          });
        }
      });

      once('aia-completed-state', '.aia-results', context).forEach(() => {
        const saved = parseSavedState(storageGet('localStorage', storageKey));
        if (saved) {
          saved.completed = true;
          storageSet('localStorage', storageKey, JSON.stringify(saved));
        }
      });

      once('aia-translations', '#aia-results-translation-form', context).forEach((form) => {
        const snapshotTranslations = () => {
          const saved = parseSavedState(storageGet('localStorage', storageKey));
          if (!saved) {
            return;
          }
          const translations = {};
          new FormData(form).forEach((value, name) => {
            const match = name.match(/^translations\[([^\]]+)\]$/);
            if (match && typeof value === 'string' && value.trim() !== '') {
              translations[match[1]] = value;
            }
          });
          saved.translationsOnResult = translations;
          saved.dirty = true;
          storageSet('localStorage', storageKey, JSON.stringify(saved));
        };
        const saveButton = form.querySelector('[data-aia-translation-save]');
        form.addEventListener('input', () => {
          snapshotTranslations();
          if (saveButton) {
            queueTranslationSave(saveButton);
          }
        });
        form.addEventListener('change', () => {
          snapshotTranslations();
          if (saveButton) {
            queueTranslationSave(saveButton);
          }
        });
        form.addEventListener('submit', snapshotTranslations, true);
        window.addEventListener('pagehide', snapshotTranslations);
      });

      once(
        'aia-result-navigation',
        '[data-aia-result-navigation]',
        context,
      ).forEach((link) => {
        link.addEventListener('pointerdown', () => {
          if (
            document.activeElement instanceof HTMLTextAreaElement &&
            document.activeElement.closest('#aia-results-translation-form')
          ) {
            document.activeElement.blur();
          }
        });
        link.addEventListener('click', (event) => {
          event.preventDefault();
          if (translationSaveButton && translationSavePending) {
            queueTranslationSave(translationSaveButton, true);
          }
          navigateWhenAjaxSettles(link);
        });
      });

      once(
        'aia-result-export',
        '[data-aia-result-export]',
        context,
      ).forEach((link) => {
        link.addEventListener('pointerdown', () => {
          if (
            document.activeElement instanceof HTMLTextAreaElement &&
            document.activeElement.closest('#aia-results-translation-form')
          ) {
            document.activeElement.blur();
          }
          if (translationSaveButton && translationSavePending) {
            queueTranslationSave(translationSaveButton, true);
          }
        });
      });

      once('aia-print', '[data-aia-print]', context).forEach((button) => {
        button.addEventListener('click', () => window.print());
      });

      once('aia-reset', '[data-aia-reset]', context).forEach((button) => {
        button.addEventListener('click', (event) => {
          if (!window.confirm(drupalSettings.aia.confirmRestart || Drupal.t('Delete all answers and start again?'))) {
            event.preventDefault();
          }
          else {
            storageRemove('localStorage', storageKey);
            storageRemove('sessionStorage', restoreGuardKey);
          }
        });
      });

    },
  };
})(Drupal, once, drupalSettings);
