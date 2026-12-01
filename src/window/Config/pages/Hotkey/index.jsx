import { unregister, isRegistered } from '@tauri-apps/api/globalShortcut';
import toast, { Toaster } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { CardBody } from '@nextui-org/react';
import { Button } from '@nextui-org/react';
import { Input } from '@nextui-org/react';
import { Card } from '@nextui-org/react';
import React, { useEffect, useState } from 'react';

import { useConfig } from '../../../../hooks/useConfig';
import { useToastStyle } from '../../../../hooks';
import { osType } from '../../../../utils/env';
import { invoke } from '@tauri-apps/api';

const keyMap = {
    Backquote: '`',
    Backslash: '\\',
    BracketLeft: '[',
    BracketRight: ']',
    Comma: ',',
    Equal: '=',
    Minus: '-',
    Plus: 'PLUS',
    Period: '.',
    Quote: "'",
    Semicolon: ';',
    Slash: '/',
    Backspace: 'Backspace',
    CapsLock: 'Capslock',
    ContextMenu: 'Contextmenu',
    Space: 'Space',
    Tab: 'Tab',
    Convert: 'Convert',
    Delete: 'Delete',
    End: 'End',
    Help: 'Help',
    Home: 'Home',
    PageDown: 'Pagedown',
    PageUp: 'Pageup',
    Escape: 'Esc',
    PrintScreen: 'Printscreen',
    ScrollLock: 'Scrolllock',
    Pause: 'Pause',
    Insert: 'Insert',
    Suspend: 'Suspend',
};

function keyDown(e, setKey) {
    e.preventDefault();
    if (e.keyCode === 8) {
        setKey('');
        return;
    }
    let newValue = '';
    if (e.ctrlKey) {
        newValue = 'Ctrl';
    }
    if (e.shiftKey) {
        newValue = `${newValue}${newValue.length > 0 ? '+' : ''}Shift`;
    }
    if (e.metaKey) {
        newValue = `${newValue}${newValue.length > 0 ? '+' : ''}${osType === 'Darwin' ? 'Command' : 'Super'}`;
    }
    if (e.altKey) {
        newValue = `${newValue}${newValue.length > 0 ? '+' : ''}Alt`;
    }
    let code = e.code;
    if (code.startsWith('Key')) {
        code = code.substring(3);
    } else if (code.startsWith('Digit')) {
        code = code.substring(5);
    } else if (code.startsWith('Numpad')) {
        code = 'Num' + code.substring(6);
    } else if (code.startsWith('Arrow')) {
        code = code.substring(5);
    } else if (code.startsWith('Intl')) {
        code = code.substring(4);
    } else if (/F\d+/.test(code)) {
    } else if (keyMap[code] !== undefined) {
        code = keyMap[code];
    } else {
        code = '';
    }
    setKey(`${newValue}${newValue.length > 0 && code.length > 0 ? '+' : ''}${code}`);
}

/**
 * Wayland session: the desktop owns the key bindings.
 *
 * pot cannot grab keys itself there (X11 grabs are never delivered), so it asks
 * the compositor for the four shortcuts once. KDE shows one confirmation dialog
 * and afterwards manages them in its own settings, which is where the user has
 * to go to change them.
 */
function PortalHotkey() {
    const { t } = useTranslation();
    const toastStyle = useToastStyle();
    const [opening, setOpening] = useState(false);
    const [shortcuts, setShortcuts] = useState([]);

    useEffect(() => {
        // The labels come from the backend so the confirmation dialog and this
        // page always use the same wording.
        invoke('portal_shortcut_list').then(
            (list) => setShortcuts(list || []),
            () => setShortcuts([])
        );
    }, []);

    function openSettings() {
        setOpening(true);
        invoke('portal_shortcut_configure')
            .catch((e) => toast.error(String(e), { style: toastStyle }))
            .finally(() => setOpening(false));
    }

    return (
        <Card>
            <Toaster />
            <CardBody>
                <div className='config-item flex-col items-start gap-3'>
                    <h3 className='my-auto'>{t('config.hotkey.portal_title')}</h3>
                    <p className='text-small opacity-70'>{t('config.hotkey.portal_notice')}</p>
                    <ul className='text-small opacity-70 list-disc pl-5'>
                        {shortcuts.map(([id, label]) => (
                            <li key={id}>{label}</li>
                        ))}
                    </ul>
                    <Button
                        size='sm'
                        variant='flat'
                        isLoading={opening}
                        onPress={openSettings}
                    >
                        {t('config.hotkey.portal_open_settings')}
                    </Button>
                </div>
            </CardBody>
        </Card>
    );
}

function X11Hotkey() {
    const [selectionTranslate, setSelectionTranslate] = useConfig('hotkey_selection_translate', '');
    const [inputTranslate, setInputTranslate] = useConfig('hotkey_input_translate', '');
    const [ocrRecognize, setOcrRecognize] = useConfig('hotkey_ocr_recognize', '');
    const [ocrTranslate, setOcrTranslate] = useConfig('hotkey_ocr_translate', '');

    const { t } = useTranslation();
    const toastStyle = useToastStyle();

    function registerHandler(name, key) {
        isRegistered(key).then((res) => {
            if (res) {
                toast.error(t('config.hotkey.is_register'), { style: toastStyle });
            } else {
                invoke('register_shortcut_by_frontend', {
                    name: name,
                    shortcut: key,
                }).then(
                    () => {
                        toast.success(t('config.hotkey.success'), { style: toastStyle });
                    },
                    (e) => {
                        toast.error(e, { style: toastStyle });
                    }
                );
            }
        });
    }

    const items = [
        ['hotkey_selection_translate', 'selection_translate', selectionTranslate, setSelectionTranslate],
        ['hotkey_input_translate', 'input_translate', inputTranslate, setInputTranslate],
        ['hotkey_ocr_recognize', 'ocr_recognize', ocrRecognize, setOcrRecognize],
        ['hotkey_ocr_translate', 'ocr_translate', ocrTranslate, setOcrTranslate],
    ];

    return (
        <Card>
            <Toaster />
            <CardBody>
                {items.map(([configKey, labelKey, value, setValue]) => (
                    <div
                        className='config-item'
                        key={configKey}
                    >
                        <h3 className='my-auto'>{t(`config.hotkey.${labelKey}`)}</h3>
                        {value !== null && (
                            <Input
                                type='hotkey'
                                variant='bordered'
                                value={value}
                                label={t('config.hotkey.set_hotkey')}
                                className='max-w-[50%]'
                                onKeyDown={(e) => {
                                    keyDown(e, setValue);
                                }}
                                onFocus={() => {
                                    unregister(value);
                                    setValue('');
                                }}
                                endContent={
                                    <Button
                                        size='sm'
                                        variant='flat'
                                        className={`${value === '' && 'hidden'}`}
                                        onPress={() => {
                                            registerHandler(configKey, value);
                                        }}
                                    >
                                        {t('common.ok')}
                                    </Button>
                                }
                            />
                        )}
                    </div>
                ))}
            </CardBody>
        </Card>
    );
}

export default function Hotkey() {
    // Decide once, when the page opens: on Wayland the desktop owns the keys.
    const [portal, setPortal] = useState(null);

    useEffect(() => {
        invoke('is_portal_shortcuts').then(
            (res) => setPortal(!!res),
            () => setPortal(false)
        );
    }, []);

    if (portal === null) {
        return null;
    }
    return portal ? <PortalHotkey /> : <X11Hotkey />;
}
