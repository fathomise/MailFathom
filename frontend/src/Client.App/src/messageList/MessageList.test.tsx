// Copyright © 2026 Krzysztof Kasprowicz
// Licensed under the GNU Affero General Public License, Version 3. See LICENSE in the project root for license information.
// Project repository: https://github.com/fathomise/MailFathom

import type { ReactElement } from 'react';
import { act, fireEvent, render, screen, waitFor, within, type RenderResult } from '@testing-library/react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ClientRequest, ClientSession, MailAccount, MailFathomTransport } from '@mailfathom/client-backend';
import { ComposingContext, type Composing } from '../composer/useComposing';
import { swipeDistance } from '../controls/swipeAcross';
import { MailboxActsContext, nothingActed, type AskedAct, type MailboxActs } from '../mailboxActs/useMailboxActs';
import { LocalizationProvider } from '../localization/Localization';
import { ToastsProvider } from '../toasts/Toasts';
import { ListedMailProvider } from './ListedMail';
import {
    SignalledChangesContext,
    nothingSignalled,
    type SignalListener,
    type SignalledChange,
    type SignalledChanges,
} from '../signals/signalledChanges';
import { everything, type MailScope } from '../workspace/mailScope';
import { WorkspaceProvider } from '../workspace/Workspace';
import { useWorkspace, type Workspace } from '../workspace/useWorkspace';
import { estimatedRowHeight } from '../messageRows/rowWindow';
import { openingListing, rowsPerPage } from './listing';
import { ExternalMarkingContext } from '../senderMark/externalMark';
import { MessageList } from './MessageList';
import { rememberedListing, rememberListing } from './rememberedListings';
import { ListedMailContext, nothingListed, type ListedMailbox } from './useListedMail';
import { newsletterMessage } from '../../../../tests/fixtures/messages';
import { listedSender, messageSenderEvidence } from '../../../../tests/fixtures/senders';

const session: ClientSession = { baseAddress: 'https://mail.example.invalid', authorization: 'Basic dGVzdA==' };

const work: MailAccount = {
    id: 'work',
    displayName: 'Work',
    synchronizationState: 'Synchronized',
    lastSynchronizedAt: '2026-08-31T09:41:00+00:00',
    behind: false,
    filesJunk: false,
    marksExternalMail: false,
    sendingAddress: null,
    shared: false,
    synchronizationStateSince: null,
    behindSince: null,
    waitingChangeCount: 0,
    oldestWaitingChangeCommittedAt: null,
};

function message(at: number, carried: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id: `message-${String(at)}`,
        account: 'work',
        folder: 'INBOX',
        threadId: null,
        subject: `Message ${String(at)}`,
        receivedAt: '2026-08-31T09:41:00+00:00',
        sentAt: null,
        senderAddress: `writer-${String(at)}@nordwind.example`,
        senderDisplayName: `Writer ${String(at)}`,
        toAddresses: ['user@example.invalid'],
        unread: false,
        flagged: false,
        answered: false,
        hasAttachments: false,
        attachmentCount: 0,
        categories: [],
        sizeOctets: 1_024,
        preview: `The opening of message ${String(at)}.`,
        sender: listedSender('unrecognized'),
        ...carried,
    };
}

// What a derivation concluded about a message, as the deployment publishes it: two readings, so the row proves it
// draws the most actionable one rather than the first one answered.
const derived = {
    derivedAt: '2026-08-31T09:41:00+00:00',
    marks: [
        {
            aspect: 'Sense',
            text: 'An invoice for August.',
            reason: 'The message attaches a document the sender calls an invoice.',
            dueAt: null,
            source: 'DeterministicRule',
            origin: 'rules/invoice',
            evidence: [],
        },
        {
            aspect: 'Commitment',
            text: 'An answer is owed by Friday.',
            reason: 'The sender asks for confirmation before the end of the week.',
            dueAt: '2026-09-04T16:00:00+00:00',
            source: 'Model',
            origin: 'agents/reader',
            evidence: ['fragment-1'],
        },
    ],
};

function pageOf(rows: readonly unknown[], cursors: Record<string, unknown> = {}): string {
    return JSON.stringify({
        emails: rows,
        nextCursor: null,
        previousCursor: null,
        pageSize: rowsPerPage,
        ...cursors,
    });
}

const wholeFolder = pageOf(Array.from({ length: rowsPerPage }, (_, at) => message(at)));

function answering(body: string, status = 200): MailFathomTransport {
    return () => Promise.resolve({ status, body, headers: {} });
}

function recording(body: string): { transport: MailFathomTransport; requests: ClientRequest[] } {
    const requests: ClientRequest[] = [];

    return {
        requests,
        transport: (request) => {
            requests.push(request);

            return Promise.resolve({ status: 200, body, headers: {} });
        },
    };
}

// What the list wrote, read back the way the rest of the client will read it: out of the workspace rather than out of
// the component that wrote it.
function SelectionProbe() {
    const { workspace } = useWorkspace();

    return <output>{JSON.stringify(workspace)}</output>;
}

function carried(): Workspace {
    const probe = screen.getAllByRole('status').find((element) => element.textContent.startsWith('{'));

    return JSON.parse(probe?.textContent ?? '') as Workspace;
}

// Opening is the frame's decision rather than the list's, so the list asks and this stands in for what the frame does
// with the ask: it writes the workspace, which is the pane composition and what every assertion below reads back.
function ListOpeningIntoTheWorkspace(drawn: {
    readonly session: ClientSession;
    readonly transport: MailFathomTransport;
    readonly scope: MailScope;
    readonly accounts: readonly MailAccount[];
    readonly online: boolean;
}) {
    const { revise } = useWorkspace();

    return (
        <MessageList
            {...drawn}
            onOpen={(storedEmailId) => {
                revise({ selection: storedEmailId });
            }}
        />
    );
}

// Writing a message is offered from the row's own menu, so the list is drawn under something that answers for it. It
// records rather than composes: what a menu item does is ask, and what the composer does with the ask is its own test.
const composing: Composing = {
    offered: true,
    drafts: false,
    opening: null,
    filedAs: null,
    compose: vi.fn(),
    close: vi.fn(),
};

function listUnder(
    transport: MailFathomTransport,
    {
        scope = everything,
        accounts = [work],
        online = true,
        changes = nothingSignalled,
        acts = nothingActed,
        writing = composing,
    }: Partial<Drawn> = {},
): ReactElement {
    return (
        <LocalizationProvider>
            <ToastsProvider>
                <ComposingContext value={writing}>
                    <MailboxActsContext value={acts}>
                        <WorkspaceProvider>
                            <SignalledChangesContext value={changes}>
                                <ListOpeningIntoTheWorkspace
                                    session={session}
                                    transport={transport}
                                    scope={scope}
                                    accounts={accounts}
                                    online={online}
                                />
                            </SignalledChangesContext>

                            <SelectionProbe />
                        </WorkspaceProvider>
                    </MailboxActsContext>
                </ComposingContext>
            </ToastsProvider>
        </LocalizationProvider>
    );
}

interface Drawn {
    readonly scope: MailScope;
    readonly accounts: readonly MailAccount[];
    readonly online: boolean;
    readonly changes: SignalledChanges;
    readonly acts: MailboxActs;

    /** What is being written, where a test says the composer is open on something. */
    readonly writing: Composing;
}

/** A deployment a test speaks for, so what a signal does to the list is asserted rather than waited for. */
function deploymentSaying(): { changes: SignalledChanges; say: (signal: SignalledChange) => void } {
    const listeners = new Set<SignalListener>();

    return {
        changes: {
            refresh: () => undefined,
            listen: (listener) => {
                listeners.add(listener);

                return () => {
                    listeners.delete(listener);
                };
            },
        },
        say: (signal) => {
            for (const listener of [...listeners]) {
                listener(signal);
            }
        },
    };
}

function renderList(transport: MailFathomTransport, drawn: Partial<Drawn> = {}): RenderResult {
    return render(listUnder(transport, drawn));
}

// The menu is the way into a selection now that no control stands over the column, so a test that picks a message out
// goes through it exactly as a reader does.
function chooseFromMenu(pressed: HTMLElement, item: string): void {
    fireEvent.contextMenu(pressed);
    fireEvent.click(screen.getByRole('menuitem', { name: item }));
}

// Inside the list rather than in the document, because the list's own rows are the only options on the screen and a
// query across the document would have to be told so.
// Every narrowing is folded away behind one control, so a test reaching for one opens the disclosure first.
function openFilters(): void {
    fireEvent.click(screen.getByText('Filters'));
}

async function rows(): Promise<HTMLElement[]> {
    const list = await screen.findByRole('listbox', { name: 'Messages' });

    return within(list).getAllByRole('option');
}

// The row for message two while it is going, which is the one row `row` below cannot reach: a row on its way out says
// so in its own line, so its name no longer ends with what the message is about.
function going2(): HTMLElement | null {
    const list = screen.getByRole('listbox', { name: 'Messages' });

    return within(list).queryByRole('option', { name: /Message 2 Archiving/ });
}

// By what it is about, which is the last part of a row's name: the name runs its parts together, so the subject is
// matched to the end of it — which is what keeps the row for message one from also being the row for message ten.
// A list whose acts record what a drag carries, under the one surface that remembers where each drawn message belongs:
// what is carried is read from there, so a selection reaching rows scrolled out of the window still travels whole.
function renderCarrying(carry: MailboxActs['carry'], refusalOf: MailboxActs['refusalOf'] = () => null): RenderResult {
    return render(
        <ListedMailProvider>
            {listUnder(answering(wholeFolder), { acts: { ...nothingActed, carry, refusalOf } })}
        </ListedMailProvider>,
    );
}

// Which messages the list handed the acts to carry, the last time it handed any.
function carriedIds(carry: Mock<MailboxActs['carry']>): readonly string[] {
    const [messages] = carry.mock.lastCall ?? [[]];

    return messages.map((message) => message.storedEmailId);
}

function row(at: number): HTMLElement {
    const list = screen.getByRole('listbox', { name: 'Messages' });

    return within(list).getByRole('option', { name: new RegExp(`Message ${String(at)}$`) });
}

// The end of a row's own animation, dispatched under the name React is actually listening for: it binds the
// vendor-prefixed name wherever the environment declares no `AnimationEvent` constructor, which jsdom does not.
function animationEnded(element: Element): void {
    const named = 'AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd';

    element.dispatchEvent(new Event(named, { bubbles: true }));
}

afterEach(() => {
    window.sessionStorage.clear();
    vi.useRealTimers();
});

describe('MessageList', () => {
    // An act that files a message elsewhere is the reader's, so the row goes at the press rather than when the
    // deployment next agrees. It goes out under the animation that says which act took it, and it is drawn until that
    // animation has run — then it is gone, and it comes back where it stood the moment the act is let go of, which is
    // all a refusal leaves behind.
    it('holds a row asked to be filed elsewhere until it has gone, then draws it again once the act is let go of', async () => {
        const transport = answering(wholeFolder);
        const leaving: MailboxActs = {
            ...nothingActed,
            asked: new Map([
                ['message-2', { act: 'archive', from: 'INBOX', leaves: true, destroys: false, awaiting: true }],
            ]),
        };
        const drawn = renderList(transport, { acts: leaving });

        await rows();

        const going = going2();

        expect(going).not.toBeNull();
        expect([...(going?.classList ?? [])]).toContain('animate-row-going');

        act(() => {
            animationEnded(going as Element);
        });

        await waitFor(() => {
            expect(going2()).toBeNull();
        });

        drawn.rerender(listUnder(transport, { acts: nothingActed }));

        expect(row(2)).toBeDefined();
    });

    // The deployment's answer replaces the claim with a new object saying the act is no longer under way. An answer
    // slower than the animation therefore arrives after the row has gone, and a row held as gone against the object it
    // went out under would be drawn again and leave a second time, under the toast reporting the act.
    it('keeps a row gone when the deployment answers the act after the row has finished leaving', async () => {
        const transport = answering(wholeFolder);
        const asked = { act: 'archive', from: 'INBOX', leaves: true, destroys: false } as const;
        const drawn = renderList(transport, {
            acts: { ...nothingActed, asked: new Map([['message-2', { ...asked, awaiting: true }]]) },
        });

        await rows();

        act(() => {
            animationEnded(going2() as Element);
        });

        await waitFor(() => {
            expect(going2()).toBeNull();
        });

        drawn.rerender(
            listUnder(transport, {
                acts: { ...nothingActed, asked: new Map([['message-2', { ...asked, awaiting: false }]]) },
            }),
        );

        expect(going2()).toBeNull();
    });

    it('draws a row leaving again where the same act is asked of it a second time', async () => {
        const transport = answering(wholeFolder);
        const asked = { act: 'archive', from: 'INBOX', leaves: true, destroys: false, awaiting: true } as const;
        const leaving: MailboxActs = { ...nothingActed, asked: new Map([['message-2', asked]]) };
        const drawn = renderList(transport, { acts: leaving });

        await rows();

        act(() => {
            animationEnded(going2() as Element);
        });

        await waitFor(() => {
            expect(going2()).toBeNull();
        });

        drawn.rerender(listUnder(transport, { acts: nothingActed }));
        drawn.rerender(
            listUnder(transport, { acts: { ...nothingActed, asked: new Map([['message-2', { ...asked }]]) } }),
        );

        expect(going2()).not.toBeNull();
    });

    // Taking a delete back is a move the mail server has yet to make, and by then the folder has usually been read
    // again without the message. The row is drawn from the press all the same, from what the list last drew of it.
    it('draws a message taken back where it stood, although the folder was read again without it', async () => {
        const deployment = deploymentSaying();
        const without = pageOf(Array.from({ length: rowsPerPage }, (_, at) => message(at)).filter((_, at) => at !== 2));
        let reads = 0;
        const transport: MailFathomTransport = () => {
            reads += 1;

            return Promise.resolve({ status: 200, body: reads === 1 ? wholeFolder : without, headers: {} });
        };
        const deleted: MailboxActs = {
            ...nothingActed,
            asked: new Map([
                ['message-2', { act: 'delete', from: 'INBOX', leaves: true, destroys: false, awaiting: false }],
            ]),
        };
        const drawn = renderList(transport, { changes: deployment.changes, acts: deleted });
        const listed = (await rows()).length;

        act(() => {
            deployment.say({ kind: 'refresh' });
        });

        // The second read has landed once the row it no longer carries has stopped being drawn on its way out.
        await waitFor(() => {
            expect(screen.queryByRole('option', { name: /Message 2 Moving to the trash/ })).toBeNull();
        });

        const takenBack: MailboxActs = {
            ...nothingActed,
            asked: new Map([
                [
                    'message-2',
                    {
                        act: 'move',
                        from: 'TRASH',
                        leaves: true,
                        destroys: false,
                        awaiting: true,
                        returnsTo: 'INBOX',
                    },
                ],
            ]),
        };

        drawn.rerender(listUnder(transport, { changes: deployment.changes, acts: takenBack }));

        await waitFor(() => {
            expect(row(2)).toBeDefined();
        });

        const standing = await rows();

        expect(standing.indexOf(row(2))).toBe(standing.indexOf(row(1)) + 1);
        expect(standing.indexOf(row(3))).toBe(standing.indexOf(row(2)) + 1);
        expect(standing.length).toBe(listed);
    });

    // The row is drawn ahead of the listing, and only for so long: a folder that goes on answering without the message
    // a minute after the first read that followed the press is believed over the press, or a message something else
    // had removed would stand in the list for good. Only the date is faked, so every wait below runs on real timers.
    it('stops drawing a message taken back once the folder has answered without it for a minute, and gives the next way back a minute of its own', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));

        const deployment = deploymentSaying();
        const without = pageOf(Array.from({ length: rowsPerPage }, (_, at) => message(at)).filter((_, at) => at !== 2));
        let carries = true;
        let reads = 0;
        const transport: MailFathomTransport = () => {
            reads += 1;

            return Promise.resolve({ status: 200, body: carries ? wholeFolder : without, headers: {} });
        };
        const claimed = (asked: AskedAct): MailboxActs => ({ ...nothingActed, asked: new Map([['message-2', asked]]) });
        const deleted = claimed({ act: 'delete', from: 'INBOX', leaves: true, destroys: false, awaiting: false });
        const takenBack = claimed({
            act: 'move',
            from: 'TRASH',
            leaves: true,
            destroys: false,
            awaiting: false,
            returnsTo: 'INBOX',
        });
        const going = (): HTMLElement | null => screen.queryByRole('option', { name: /Message 2 Moving to the trash/ });
        const standing = (): HTMLElement | null => screen.queryByRole('option', { name: /Message 2$/ });

        // The folder read again, and the answer landed: the read is counted as it goes out, and what it answered is
        // written a task later.
        async function readAgain(): Promise<void> {
            const before = reads;

            act(() => {
                deployment.say({ kind: 'refresh' });
            });
            await waitFor(() => {
                expect(reads).toBe(before + 1);
            });
            await act(async () => {
                await new Promise((resolve) => {
                    setTimeout(resolve, 0);
                });
            });
        }

        const drawn = renderList(transport, { changes: deployment.changes, acts: deleted });

        await rows();
        carries = false;
        await readAgain();
        await waitFor(() => {
            expect(going()).toBeNull();
        });

        drawn.rerender(listUnder(transport, { changes: deployment.changes, acts: takenBack }));
        await waitFor(() => {
            expect(standing()).not.toBeNull();
        });

        // The first read after the press is where the minute starts, and a read inside it changes nothing.
        await readAgain();
        vi.setSystemTime(new Date('2026-03-02T10:00:59Z'));
        await readAgain();
        expect(standing()).not.toBeNull();

        vi.setSystemTime(new Date('2026-03-02T10:01:01Z'));
        await readAgain();
        await waitFor(() => {
            expect(standing()).toBeNull();
        });

        // The message is listed again, deleted again, and taken back again: a row leaving afresh starts over.
        carries = true;
        drawn.rerender(listUnder(transport, { changes: deployment.changes, acts: deleted }));
        await readAgain();
        await waitFor(() => {
            expect(going()).not.toBeNull();
        });

        carries = false;
        await readAgain();
        await waitFor(() => {
            expect(going()).toBeNull();
        });

        drawn.rerender(listUnder(transport, { changes: deployment.changes, acts: takenBack }));
        await waitFor(() => {
            expect(standing()).not.toBeNull();
        });
    });

    // A row above an open menu finishing its way out moves every row below it up by one, so a menu that read its row
    // again would act on whichever message had moved into that place.
    it('acts on the message its menu was opened on after a row above it has gone', async () => {
        const performed = vi.fn();

        render(
            <ListedMailProvider>
                {listUnder(answering(wholeFolder), {
                    acts: {
                        ...nothingActed,
                        refusalOf: () => null,
                        perform: performed,
                        asked: new Map([
                            [
                                'message-2',
                                { act: 'archive', from: 'INBOX', leaves: true, destroys: false, awaiting: true },
                            ],
                        ]),
                    },
                })}
            </ListedMailProvider>,
        );

        await rows();
        fireEvent.contextMenu(row(4));

        act(() => {
            animationEnded(going2() as Element);
        });

        await waitFor(() => {
            expect(going2()).toBeNull();
        });

        fireEvent.click(screen.getByRole('menuitem', { name: 'Flag' }));

        expect(performed).toHaveBeenCalledWith('flag', [expect.objectContaining({ storedEmailId: 'message-4' })]);
    });

    it('hands focus back to the message its menu was opened on after a row above it has gone', async () => {
        render(
            <ListedMailProvider>
                {listUnder(answering(wholeFolder), {
                    acts: {
                        ...nothingActed,
                        refusalOf: () => null,
                        asked: new Map([
                            [
                                'message-2',
                                { act: 'archive', from: 'INBOX', leaves: true, destroys: false, awaiting: true },
                            ],
                        ]),
                    },
                })}
            </ListedMailProvider>,
        );

        await rows();
        fireEvent.contextMenu(row(4));

        act(() => {
            animationEnded(going2() as Element);
        });

        await waitFor(() => {
            expect(going2()).toBeNull();
        });

        fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Flag' }), { key: 'Escape' });

        expect(document.activeElement).toBe(row(4));
    });

    // The other half of the same rule. An act performed on the selection reaches every row the list holds, and most of
    // them are past the window's edges, where nothing is mounted and nothing reports an animation ending. Held for an
    // animation they cannot play, those rows would stand in the length of the list until a scroll swept the lot — and
    // that sweep is a page of rows taken out from under the reader's cursor mid-gesture.
    it('takes a whole selection out at the press rather than holding rows no reader could watch go', async () => {
        const filed = Array.from({ length: 30 }, (_, at): [string, AskedAct] => [
            `message-${String(at)}`,
            { act: 'archive', from: 'INBOX', leaves: true, destroys: false, awaiting: true },
        ]);

        renderList(answering(wholeFolder), { acts: { ...nothingActed, asked: new Map(filed) } });

        const drawn = await rows();

        expect(drawn.some((option) => option.textContent.includes('Archiving'))).toBe(false);
        expect(row(30)).toBeDefined();
        expect(screen.queryByRole('option', { name: /Message 0$/ })).toBeNull();
    });

    it('says it is reading from the moment the read starts, where the mail will appear', () => {
        renderList(() => new Promise(() => undefined));

        expect(screen.getByText('Reading your mail…')).toBeDefined();
    });

    // What the skeleton standing in that space looks like is held against the design as images rather than asserted
    // here: it is `aria-hidden` by construction, and jsdom computes no layout, so what this suite can say about the
    // wait is what a person meets — the sentence while it lasts, the mail once it lands, and neither of them twice.
    it('says it is reading until the mail is there, and says nothing of the sort once it is', async () => {
        renderList(answering(wholeFolder));

        expect(screen.getByText('Reading your mail…')).toBeDefined();
        expect(screen.queryByRole('listbox', { name: 'Messages' })).toBeNull();

        expect(await rows()).not.toHaveLength(0);
        expect(screen.queryByText('Reading your mail…')).toBeNull();
    });

    it('draws a row carrying who wrote, what about, and when, and not the opening the design leaves off', async () => {
        renderList(answering(wholeFolder));

        const drawn = await rows();

        expect(drawn[0]?.textContent).toContain('Writer 0');
        expect(drawn[0]?.textContent).toContain('Message 0');
        expect(drawn[0]?.textContent).not.toContain('The opening of message 0.');
        expect(drawn[0]?.querySelector('time')?.getAttribute('datetime')).toBe('2026-08-31T09:41:00+00:00');
    });

    it('says what the mail server last reported about a message, in words rather than in a mark alone', async () => {
        const marked = pageOf([
            message(0, { unread: true, flagged: true, answered: true, hasAttachments: true, attachmentCount: 3 }),
        ]);

        renderList(answering(marked));

        const drawn = await rows();

        expect(drawn[0]?.textContent).toContain('Unread');
        expect(drawn[0]?.textContent).toContain('Flagged');
        expect(drawn[0]?.textContent).toContain('Answered');
        expect(drawn[0]?.textContent).toContain('3 attached');
    });

    it('holds far fewer rows in the document than the page it read', async () => {
        renderList(answering(wholeFolder));

        expect((await rows()).length).toBeLessThan(rowsPerPage / 2);
    });

    it('asks for the folder the scope names rather than for every folder', async () => {
        const { transport, requests } = recording(wholeFolder);

        renderList(transport, { scope: { kind: 'folder', accountId: 'work', folderId: 'ARCHIVE-2024' } });
        await rows();

        expect(requests[0]?.path).toContain('account=work');
        expect(requests[0]?.path).toContain('folder=ARCHIVE-2024');
    });

    it('continues from the cursor the folder was left at rather than from its leading end', async () => {
        rememberListing(session.baseAddress, everything, {
            order: 'newestFirst',
            filters: openingListing.filters,
            readingsShown: true,
            cursor: 'where-they-were',
            readAs: 'forward',
            rowInPage: 3,
        });

        const { transport, requests } = recording(wholeFolder);

        renderList(transport);
        await rows();

        expect(requests[0]?.path).toContain('cursor=where-they-were');
    });

    it('reads nothing above the page it continued into, which nobody scrolled to', async () => {
        rememberListing(session.baseAddress, everything, {
            order: 'newestFirst',
            filters: openingListing.filters,
            readingsShown: true,
            cursor: 'where-they-were',
            readAs: 'forward',
            rowInPage: rowsPerPage - 1,
        });

        const { transport, requests } = recording(
            pageOf(
                Array.from({ length: rowsPerPage }, (_, at) => message(at)),
                { previousCursor: 'the-page-above' },
            ),
        );

        renderList(transport);
        await rows();

        expect(requests.map((asked) => asked.path).filter((path) => path.includes('direction=backward'))).toStrictEqual(
            [],
        );
    });

    it('keeps reading past a page that answered with no rows and a cursor onward', async () => {
        const requests: ClientRequest[] = [];
        const transport: MailFathomTransport = (request) => {
            requests.push(request);

            return Promise.resolve({
                status: 200,
                headers: {},
                body:
                    requests.length === 1
                        ? pageOf([], { nextCursor: 'the-page-after' })
                        : pageOf([message(0)], { previousCursor: 'the-page-above' }),
            });
        };

        renderList(transport);
        await rows();

        expect(requests[1]?.path).toContain('cursor=the-page-after');
    });

    it('says what failed and offers the way out of the one failure a second attempt answers', async () => {
        renderList(answering('', 503));

        expect(await screen.findByText('This folder could not be read: unavailable.')).toBeDefined();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    });

    it('offers no second attempt for a failure that repeats identically', async () => {
        renderList(answering('', 403));

        expect(await screen.findByText('This folder could not be read: unauthorized.')).toBeDefined();
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('says which part of the folder could not be read above the rows it already drew', async () => {
        let reads = 0;

        renderList(() => {
            reads += 1;

            return Promise.resolve(
                reads === 1
                    ? {
                          status: 200,
                          body: pageOf([message(0), message(1)], { nextCursor: 'the-page-after' }),
                          headers: {},
                      }
                    : { status: 503, body: '', headers: {} },
            );
        });

        expect(await screen.findByText('Part of this folder could not be read: unavailable.')).toBeDefined();
        expect(row(1)).toBeDefined();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    });

    it('reads the part it could not read again when the reader tries again', async () => {
        let reads = 0;

        renderList(() => {
            reads += 1;

            return Promise.resolve(
                reads === 1
                    ? {
                          status: 200,
                          body: pageOf([message(0), message(1)], { nextCursor: 'the-page-after' }),
                          headers: {},
                      }
                    : reads === 2
                      ? { status: 503, body: '', headers: {} }
                      : { status: 200, body: pageOf([message(2)]), headers: {} },
            );
        });

        fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

        expect(await screen.findByRole('option', { name: /Message 2$/ })).toBeDefined();
        expect(screen.queryByText('Part of this folder could not be read: unavailable.')).toBeNull();
    });

    it('says it is reading more below the rows it drew while the next page is read', async () => {
        let reads = 0;

        renderList(() => {
            reads += 1;

            return reads === 1
                ? Promise.resolve({
                      status: 200,
                      body: pageOf([message(0), message(1)], { nextCursor: 'the-page-after' }),
                      headers: {},
                  })
                : new Promise(() => undefined);
        });

        expect(await screen.findByText('Reading more…')).toBeDefined();
        expect(row(1)).toBeDefined();
    });

    // A page the reader scrolled far enough from is let go of and keeps only its place, so scrolling back into it
    // finds the space its rows stood in, each saying it is on its way, until the page has been read again.
    it('draws the rows of a page it let go of as being read again once the reader scrolls back to them', async () => {
        let leadingReads = 0;

        renderList((request) => {
            const cursor = new URL(request.path, session.baseAddress).searchParams.get('cursor');
            const page = cursor === null ? 0 : Number(cursor.replace('page-', ''));

            if (cursor === null) {
                leadingReads += 1;

                if (leadingReads > 1) {
                    return new Promise(() => undefined);
                }
            }

            return Promise.resolve({
                status: 200,
                headers: {},
                body: pageOf(
                    Array.from({ length: 5 }, (_, at) => message(page * 5 + at)),
                    { nextCursor: `page-${String(page + 1)}` },
                ),
            });
        });

        await screen.findByRole('option', { name: /Message 11$/ });

        const scroller = screen.getByRole('listbox', { name: 'Messages' }).parentElement;

        if (scroller === null) {
            throw new Error('The list draws no scroller around its rows.');
        }

        fireEvent.scroll(scroller, { target: { scrollTop: 14 * estimatedRowHeight } });
        await screen.findByRole('option', { name: /Message 19$/ });

        fireEvent.scroll(scroller, { target: { scrollTop: 24 * estimatedRowHeight } });

        // The page the scroll reaches is read before the reader scrolls on, since it is what puts the first page far
        // enough behind them to be let go of, and only a scroll lets go of one: a page answering after the scroll that
        // reached it leaves the first page held until the next.
        await screen.findByRole('option', { name: /Message 24$/ });
        fireEvent.scroll(scroller, { target: { scrollTop: 24 * estimatedRowHeight } });
        fireEvent.scroll(scroller, { target: { scrollTop: 0 } });

        expect(await screen.findAllByRole('option', { name: 'Reading this message again…' })).toHaveLength(5);
        expect(row(5)).toBeDefined();
    });

    it('says an empty folder is empty', async () => {
        renderList(answering(pageOf([])));

        expect(await screen.findByText('There is no mail in this folder.')).toBeDefined();
    });

    // A folder every row of which has gone is empty from where the reader stands, and the act landing changes nothing
    // the list holds — the read it would take to see it is not asked again — so it says so then rather than standing
    // in a state no act ends. It says it once every row has *gone* rather than at the press: the rows are still on the
    // screen while they go, and a folder that called itself empty over two rows going out would be answering the act
    // before the act had been drawn.
    it('says a folder is empty once every message drawn in it has gone', async () => {
        renderList(answering(pageOf([message(0), message(1)])), {
            acts: {
                ...nothingActed,
                asked: new Map([
                    ['message-0', { act: 'archive', from: 'INBOX', leaves: true, destroys: false, awaiting: true }],
                    ['message-1', { act: 'archive', from: 'INBOX', leaves: true, destroys: false, awaiting: true }],
                ]),
            },
        });

        const going = await rows();

        expect(going).toHaveLength(2);
        expect(screen.queryByText('There is no mail in this folder.')).toBeNull();

        act(() => {
            for (const element of going) {
                animationEnded(element);
            }
        });

        expect(await screen.findByText('There is no mail in this folder.')).toBeDefined();
        expect(screen.queryByRole('listbox', { name: 'Messages' })).toBeNull();
    });

    it('tells a folder nothing has been taken into yet apart from an empty one', async () => {
        renderList(answering(pageOf([])), { accounts: [{ ...work, synchronizationState: 'NeverSynchronized' }] });

        expect(
            await screen.findByText(
                'Nothing has been taken into this server from this mailbox yet, so there is nothing to show. The folder is not empty - it has not been read.',
            ),
        ).toBeDefined();
    });

    it('says a mailbox that stopped synchronizing may be holding less than the mail server does', async () => {
        renderList(answering(pageOf([])), { accounts: [{ ...work, synchronizationState: 'Unreachable' }] });

        expect(
            await screen.findByText(
                'This mailbox stopped synchronizing, so what is here may be less than the mail server holds.',
            ),
        ).toBeDefined();
    });

    it('says nothing matched where the reader narrowed the list themselves', async () => {
        renderList(answering(pageOf([])));

        await screen.findByText('There is no mail in this folder.');
        openFilters();
        fireEvent.click(screen.getByLabelText('Only unread'));

        expect(
            await screen.findByText('No message in this folder matches what the list is narrowed to.'),
        ).toBeDefined();
    });

    it('says a folder narrowed by a reading may simply not have been read, rather than saying nothing matched', async () => {
        renderList(answering(pageOf([])));

        await screen.findByText('There is no mail in this folder.');
        openFilters();
        fireEvent.click(screen.getByRole('button', { name: 'Why this may matter' }));

        expect(
            await screen.findByText(
                'No message in this folder carries the reading the list is narrowed to. Either none of them does, or MailFathom has not read this folder yet.',
            ),
        ).toBeDefined();
    });

    it('says the machine is offline rather than reporting a deployment that did not answer', () => {
        renderList(answering(wholeFolder), { online: false });

        expect(
            screen.getByText('This machine is offline. The client reconnects on its own when the network comes back.'),
        ).toBeDefined();
    });

    it('keeps the rows it drew when the machine goes offline, and leaves saying so to the frame', async () => {
        const transport = answering(wholeFolder);
        const drawn = renderList(transport);
        const before = (await rows()).length;

        drawn.rerender(listUnder(transport, { online: false }));

        expect((await rows()).length).toBe(before);
        expect(
            screen.queryByText(
                'This machine is offline. The client reconnects on its own when the network comes back.',
            ),
        ).toBeNull();
    });

    it('reads the folder again under a filter the reader turned on, from its leading end', async () => {
        const { transport, requests } = recording(wholeFolder);

        renderList(transport);
        await rows();
        openFilters();
        fireEvent.click(screen.getByLabelText('Only unread'));
        await rows();

        expect(requests.at(-1)?.path).toContain('unread=true');
        expect(requests.at(-1)?.path).not.toContain('cursor=');
    });

    it('reads the folder again in the order the reader chose', async () => {
        const { transport, requests } = recording(wholeFolder);

        renderList(transport);
        await rows();
        openFilters();
        fireEvent.click(screen.getByRole('radio', { name: 'Oldest first' }));
        await rows();

        expect(requests.at(-1)?.path).toContain('order=oldestFirst');
    });

    it('keeps the order and the filters with the folder, so returning to it reads it the same way', async () => {
        renderList(answering(wholeFolder));

        await rows();
        openFilters();
        fireEvent.click(screen.getByRole('radio', { name: 'Oldest first' }));
        await rows();

        expect(rememberedListing(session.baseAddress, everything).order).toBe('oldestFirst');
    });

    it('offers no junk control for a folder the reader has already pointed at', async () => {
        renderList(answering(wholeFolder), { scope: { kind: 'folder', accountId: 'work', folderId: 'Spam' } });

        await rows();

        expect(screen.queryByLabelText('Include spam')).toBeNull();
    });

    it('opens a message when it is pointed at, and picks nothing out, so the toolbar stays over the list', async () => {
        renderList(answering(wholeFolder));

        await rows();
        fireEvent.pointerDown(row(2));
        fireEvent.pointerUp(row(2));

        expect(carried().selected).toStrictEqual([]);
        expect(carried().selection).toBe('message-2');
    });

    // A drafts folder holds what somebody was writing rather than what arrived, so the reading pane is the wrong
    // surface for one: what a reader asked for is the words back under their own cursor.
    it('opens a draft in the composer rather than in the reading pane, and leaves the pane where it was', async () => {
        renderList(answering(wholeFolder), {
            acts: { ...nothingActed, folderRoleOf: () => 'Drafts', holdsDraft: () => true },
        });

        await rows();
        fireEvent.pointerDown(row(2));
        fireEvent.pointerUp(row(2));

        expect(composing.compose).toHaveBeenCalledWith({ kind: 'draft', storedEmailId: 'message-2' });
        expect(carried().selection).toBeNull();
    });

    // A draft opens in the composer, so nothing in the workspace names it as open: the composer is what says which
    // row is the open one, by the message it was opened on and by the message its draft is filed as since the last save.
    it.each([
        { said: 'the message it was opened on', filedAs: null, open: 2 },
        { said: 'the message its draft is filed as after a save', filedAs: 'message-4', open: 4 },
    ])('draws the draft open in the composer as the open row, by $said', async ({ filedAs, open }) => {
        renderList(answering(wholeFolder), {
            acts: { ...nothingActed, folderRoleOf: () => 'Drafts', holdsDraft: () => true },
            writing: { ...composing, opening: { kind: 'draft', storedEmailId: 'message-2' }, filedAs },
        });

        await rows();

        expect(row(open).getAttribute('aria-current')).toBe('true');
        expect(row(0).getAttribute('aria-current')).toBeNull();
    });

    // What makes a message one to carry on writing is the folder it stands in, never what it once was: a draft deleted
    // into the trash is mail to read there, and opening it in the composer would edit something already thrown away.
    it('opens a draft standing in the trash in the reading pane, as the mail it is there', async () => {
        renderList(answering(wholeFolder), {
            acts: { ...nothingActed, folderRoleOf: () => 'Trash', holdsDraft: () => false },
        });

        await rows();
        fireEvent.pointerDown(row(2));
        fireEvent.pointerUp(row(2));

        await waitFor(() => {
            expect(carried().selection).toBe('message-2');
        });
        expect(composing.compose).not.toHaveBeenCalled();
    });

    it('picks a message out rather than opening it while others are already picked out', async () => {
        renderList(answering(wholeFolder));

        await rows();
        fireEvent.pointerDown(row(1), { ctrlKey: true });
        fireEvent.pointerUp(row(1), { ctrlKey: true });
        fireEvent.pointerDown(row(3));
        fireEvent.pointerUp(row(3));

        expect(carried().selected).toStrictEqual(['message-1', 'message-3']);
        expect(carried().selection).toBeNull();
    });

    it('adds a message to the selection when the pointer holds the modifier key', async () => {
        renderList(answering(wholeFolder));

        await rows();
        fireEvent.pointerDown(row(1), { ctrlKey: true });
        fireEvent.pointerUp(row(1), { ctrlKey: true });
        fireEvent.pointerDown(row(3), { ctrlKey: true });
        fireEvent.pointerUp(row(3), { ctrlKey: true });

        expect(carried().selected).toStrictEqual(['message-1', 'message-3']);
    });

    it('takes a message out of the selection when the modifier key picks it a second time', async () => {
        renderList(answering(wholeFolder));

        await rows();
        fireEvent.pointerDown(row(1), { ctrlKey: true });
        fireEvent.pointerUp(row(1), { ctrlKey: true });
        fireEvent.pointerDown(row(3), { ctrlKey: true });
        fireEvent.pointerUp(row(3), { ctrlKey: true });
        fireEvent.pointerDown(row(3), { ctrlKey: true });
        fireEvent.pointerUp(row(3), { ctrlKey: true });

        expect(carried().selected).toStrictEqual(['message-1']);
    });

    it('selects the run between the anchor and the message shift reached', async () => {
        renderList(answering(wholeFolder));

        await rows();
        fireEvent.pointerDown(row(1));
        fireEvent.pointerUp(row(1));
        fireEvent.pointerDown(row(4), { shiftKey: true });
        fireEvent.pointerUp(row(4), { shiftKey: true });

        expect(carried().selected).toStrictEqual(['message-1', 'message-2', 'message-3', 'message-4']);
    });

    it('carries the one message a drag started on where nothing is picked out, and opens nothing', async () => {
        const carry = vi.fn<MailboxActs['carry']>();

        renderCarrying(carry);

        await rows();
        fireEvent.pointerDown(row(2));
        fireEvent.dragStart(row(2), { dataTransfer: { setData: () => undefined } });

        expect(carriedIds(carry)).toStrictEqual(['message-2']);
        expect(carried().selection).toBeNull();
    });

    it('carries the whole selection where the drag started on one of several picked out', async () => {
        const carry = vi.fn<MailboxActs['carry']>();

        renderCarrying(carry);

        await rows();
        fireEvent.pointerDown(row(1), { ctrlKey: true });
        fireEvent.pointerUp(row(1), { ctrlKey: true });
        fireEvent.pointerDown(row(3), { ctrlKey: true });
        fireEvent.pointerUp(row(3), { ctrlKey: true });
        fireEvent.pointerDown(row(3));
        fireEvent.dragStart(row(3), { dataTransfer: { setData: () => undefined } });

        expect(carriedIds(carry)).toStrictEqual(['message-1', 'message-3']);
        expect(carried().selected).toStrictEqual(['message-1', 'message-3']);
    });

    it('carries the one message a drag started on outside the selection, leaving the selection as it was', async () => {
        const carry = vi.fn<MailboxActs['carry']>();

        renderCarrying(carry);

        await rows();
        fireEvent.pointerDown(row(1), { ctrlKey: true });
        fireEvent.pointerUp(row(1), { ctrlKey: true });
        fireEvent.pointerDown(row(3), { ctrlKey: true });
        fireEvent.pointerUp(row(3), { ctrlKey: true });
        fireEvent.pointerDown(row(2));
        fireEvent.dragStart(row(2), { dataTransfer: { setData: () => undefined } });

        expect(carriedIds(carry)).toStrictEqual(['message-2']);
        expect(carried().selected).toStrictEqual(['message-1', 'message-3']);
    });

    it('offers no drag where the move itself is refused, which no folder would then take', async () => {
        renderCarrying(vi.fn<MailboxActs['carry']>(), () => 'notOffered');

        expect((await rows()).every((drawn) => drawn.getAttribute('draggable') === 'false')).toBe(true);
    });

    it('offers no drag under a pointer a finger drives, the move dialog being what a finger reaches', async () => {
        const declared = Object.getOwnPropertyDescriptor(window, 'matchMedia');

        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            value: (query: string) => ({
                matches: query.includes('coarse'),
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
            }),
        });

        try {
            renderCarrying(vi.fn<MailboxActs['carry']>());

            expect((await rows()).every((drawn) => drawn.getAttribute('draggable') === 'false')).toBe(true);
        } finally {
            if (declared === undefined) {
                Reflect.deleteProperty(window, 'matchMedia');
            } else {
                Object.defineProperty(window, 'matchMedia', declared);
            }
        }
    });

    it('answers a right-click on a row with its menu, headed by what the row is about', async () => {
        renderList(answering(wholeFolder));

        await rows();
        fireEvent.contextMenu(row(1));

        expect(screen.getByRole('menu', { name: 'Message 1' })).toBeTruthy();
    });

    it('picks messages out one at a time from their own menus, which is how a finger reaches a selection', async () => {
        renderList(answering(wholeFolder));

        await rows();
        chooseFromMenu(row(1), 'Select messages');
        chooseFromMenu(row(3), 'Select messages');

        expect(carried().selected).toStrictEqual(['message-1', 'message-3']);
    });

    it('leaves what is open alone while messages are being picked out for a question', async () => {
        renderList(answering(wholeFolder));

        await rows();
        chooseFromMenu(row(1), 'Select messages');

        expect(carried().selection).toBeNull();
    });

    it('opens that menu from the keyboard, on the row focus is on', async () => {
        renderList(answering(wholeFolder));

        const listed = await screen.findByRole('listbox', { name: 'Messages' });

        fireEvent.keyDown(listed, { key: 'ArrowDown' });
        fireEvent.keyDown(listed, { key: 'ContextMenu' });

        expect(screen.getByRole('menu', { name: 'Message 1' })).toBeTruthy();
    });

    it('takes the menu off the screen once an item has been chosen', async () => {
        renderList(answering(wholeFolder));

        await rows();
        chooseFromMenu(row(1), 'Select messages');

        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('says where the mail it drew belongs, which is what an act on a selection needs and the workspace never keeps', async () => {
        const listed = { ...nothingListed, drew: vi.fn() };

        render(<ListedMailContext value={listed}>{listUnder(answering(wholeFolder))}</ListedMailContext>);

        await rows();

        expect(listed.drew).toHaveBeenCalledWith(
            expect.arrayContaining([expect.objectContaining({ id: 'message-1', account: 'work', folder: 'INBOX' })]),
            expect.any(Number),
        );
    });

    it('selects everything it is showing when a surface outside it asks, and stops offering that as it leaves', async () => {
        const asked: (ListedMailbox | null)[] = [];
        const listed = {
            ...nothingListed,
            listing: (list: ListedMailbox | null) => {
                asked.push(list);
            },
        };

        const drawn = render(<ListedMailContext value={listed}>{listUnder(answering(wholeFolder))}</ListedMailContext>);

        await rows();
        act(() => {
            asked.at(-1)?.selectAll();
        });

        expect(carried().selected).toHaveLength(rowsPerPage);

        drawn.unmount();

        expect(asked.at(-1)).toBeNull();
    });

    // The tree draws the standing views and the list is what holds a folder's filters, so pressing one there is an ask
    // rather than a second way of reading mail: what arrives here is the same narrowing the panel writes.
    it('reads the folder again narrowed to what a standing view stands on when the tree asks for one', async () => {
        const asked: (ListedMailbox | null)[] = [];
        const listed = {
            ...nothingListed,
            listing: (list: ListedMailbox | null) => {
                asked.push(list);
            },
        };
        const { transport, requests } = recording(wholeFolder);

        render(<ListedMailContext value={listed}>{listUnder(transport)}</ListedMailContext>);

        await rows();
        act(() => {
            asked.at(-1)?.stand('needsDecision');
        });

        await waitFor(() => {
            expect(requests.at(-1)?.path).toContain('carriesMark=Significance');
        });
    });

    // The bar above the list hands focus back before it clears the selection and disappears, and the row the keyboard
    // was left on is where a reader was before they picked anything out.
    it('puts focus back on the row it left the keyboard on when a surface outside it hands focus over', async () => {
        const asked: (ListedMailbox | null)[] = [];
        const listed = {
            ...nothingListed,
            listing: (list: ListedMailbox | null) => {
                asked.push(list);
            },
        };

        render(<ListedMailContext value={listed}>{listUnder(answering(wholeFolder))}</ListedMailContext>);

        const drawn = await rows();

        act(() => {
            asked.at(-1)?.takeFocus();
        });

        expect(document.activeElement).toBe(drawn[0]);
    });

    // Whatever asked a message out of the folder — a control, a menu, a swipe, a drop on a folder — says so to the list,
    // which is what holds the selection's rows and knows which row comes next.
    describe('told that messages were asked out of the folder', () => {
        async function listedUnder(): Promise<() => ListedMailbox | null | undefined> {
            const asked: (ListedMailbox | null)[] = [];
            const listed = {
                ...nothingListed,
                listing: (list: ListedMailbox | null) => {
                    asked.push(list);
                },
            };

            render(<ListedMailContext value={listed}>{listUnder(answering(wholeFolder))}</ListedMailContext>);
            await rows();

            return () => asked.at(-1);
        }

        function openRow(at: number): void {
            const list = screen.getByRole('listbox', { name: 'Messages' });

            for (let moved = 0; moved < at; moved += 1) {
                fireEvent.keyDown(list, { key: 'ArrowDown' });
            }

            fireEvent.keyDown(list, { key: 'Enter' });
        }

        it('lets go of them in the selection and keeps the rest picked out', async () => {
            const list = await listedUnder();

            act(() => {
                list()?.selectAll();
            });
            act(() => {
                list()?.left(['message-1', 'message-3']);
            });

            expect(carried().selected).toHaveLength(rowsPerPage - 2);
            expect(carried().selected).not.toContain('message-1');
            expect(carried().selected).not.toContain('message-3');
        });

        it('opens the message after the open one where the open one is among them', async () => {
            const list = await listedUnder();

            openRow(1);
            act(() => {
                list()?.left(['message-1', 'message-2']);
            });

            expect(carried().selection).toBe('message-3');
        });

        it('opens the message before the open one where nothing stands after it', async () => {
            const list = await listedUnder();

            openRow(rowsPerPage - 1);
            act(() => {
                list()?.left([`message-${String(rowsPerPage - 1)}`]);
            });

            expect(carried().selection).toBe(`message-${String(rowsPerPage - 2)}`);
        });

        it('leaves the open message open where it is not among them', async () => {
            const list = await listedUnder();

            openRow(1);
            act(() => {
                list()?.left(['message-4']);
            });

            expect(carried().selection).toBe('message-1');
        });
    });

    it('moves through the list from the keyboard without picking out what it moves onto', async () => {
        renderList(answering(wholeFolder));

        const drawn = await rows();

        fireEvent.keyDown(screen.getByRole('listbox', { name: 'Messages' }), { key: 'ArrowDown' });

        expect(carried().selected).toStrictEqual([]);
        expect(carried().selection).toBeNull();
        expect(drawn[1]?.getAttribute('tabindex')).toBe('0');
    });

    it('opens the message the keyboard is on', async () => {
        renderList(answering(wholeFolder));

        await rows();
        const list = screen.getByRole('listbox', { name: 'Messages' });

        fireEvent.keyDown(list, { key: 'ArrowDown' });
        fireEvent.keyDown(list, { key: 'Enter' });

        expect(carried().selection).toBe('message-1');
    });

    it('picks a message out from the keyboard without opening it', async () => {
        renderList(answering(wholeFolder));

        await rows();
        const list = screen.getByRole('listbox', { name: 'Messages' });

        fireEvent.keyDown(list, { key: 'ArrowDown', ctrlKey: true });
        fireEvent.keyDown(list, { key: ' ' });

        expect(carried().selected).toStrictEqual(['message-1']);
        expect(carried().selection).toBeNull();
    });

    it('extends the selection when the keyboard moves with shift held', async () => {
        renderList(answering(wholeFolder));

        await rows();
        const list = screen.getByRole('listbox', { name: 'Messages' });

        fireEvent.keyDown(list, { key: 'ArrowDown' });
        fireEvent.keyDown(list, { key: 'ArrowDown', shiftKey: true });

        expect(carried().selected).toStrictEqual(['message-1', 'message-2']);
    });

    it('moves focus back up the list without picking out what it moves onto', async () => {
        renderList(answering(wholeFolder));

        await rows();
        const list = screen.getByRole('listbox', { name: 'Messages' });

        fireEvent.keyDown(list, { key: 'ArrowDown' });
        fireEvent.keyDown(list, { key: 'ArrowDown' });
        fireEvent.keyDown(list, { key: 'ArrowUp' });

        await waitFor(() => {
            expect(document.activeElement).toBe(row(1));
        });
        expect(carried().selected).toStrictEqual([]);
        expect(carried().selection).toBeNull();
    });

    it('moves focus to the first row on Home', async () => {
        renderList(answering(wholeFolder));

        await rows();
        const list = screen.getByRole('listbox', { name: 'Messages' });

        fireEvent.keyDown(list, { key: 'ArrowDown' });
        fireEvent.keyDown(list, { key: 'ArrowDown' });
        fireEvent.keyDown(list, { key: 'Home' });

        await waitFor(() => {
            expect(document.activeElement).toBe(row(0));
        });
    });

    it('opens the row’s menu on Shift+F10, the chord for a keyboard with no menu key', async () => {
        renderList(answering(wholeFolder));

        await rows();
        const list = screen.getByRole('listbox', { name: 'Messages' });

        fireEvent.keyDown(list, { key: 'ArrowDown' });
        fireEvent.keyDown(list, { key: 'F10', shiftKey: true });

        expect(await screen.findByRole('menu', { name: 'Message 1' })).toBeTruthy();
    });

    // Moving with the modifier held is how a keyboard walks to the next message to pick out without losing the run it
    // started, so shift afterwards extends from where the run began rather than from where the walk ended.
    it('leaves the anchor where it was when the keyboard moves with the modifier held', async () => {
        renderList(answering(wholeFolder));

        await rows();
        const list = screen.getByRole('listbox', { name: 'Messages' });

        fireEvent.keyDown(list, { key: 'ArrowDown' });
        fireEvent.keyDown(list, { key: 'ArrowDown', ctrlKey: true });
        fireEvent.keyDown(list, { key: 'ArrowDown', ctrlKey: true });
        fireEvent.keyDown(list, { key: 'ArrowDown', shiftKey: true });

        expect(carried().selected).toStrictEqual(['message-1', 'message-2', 'message-3', 'message-4']);
    });

    it('reports the list as one whose length no page answers, rather than as one the length of what is held', async () => {
        renderList(answering(wholeFolder));

        expect((await rows())[0]?.getAttribute('aria-setsize')).toBe('-1');
    });

    it.each([
        ['Only flagged', 'flagged=true'],
        ['Only with attachments', 'hasAttachments=true'],
        ['Include spam', 'includeJunk=true'],
    ])('reads the folder again under %s', async (control, asked) => {
        const { transport, requests } = recording(wholeFolder);

        renderList(transport);
        await rows();
        openFilters();
        fireEvent.click(screen.getByLabelText(control));
        await rows();

        expect(requests.at(-1)?.path).toContain(asked);
    });

    it('draws a message carrying no subject as one with no subject rather than as a blank line', async () => {
        renderList(answering(pageOf([message(0, { subject: null })])));

        expect((await rows())[0]?.textContent).toContain('No subject');
    });

    it('draws a message whose sender could not be read as one with no sender', async () => {
        renderList(answering(pageOf([message(0, { senderDisplayName: null, senderAddress: null, toAddresses: [] })])));

        expect((await rows())[0]?.textContent).toContain('No sender');
    });

    it('falls back to who a message was written to where it carries no sender at all', async () => {
        renderList(answering(pageOf([message(0, { senderDisplayName: null, senderAddress: null })])));

        expect((await rows())[0]?.textContent).toContain('user@example.invalid');
    });

    it('draws no time for a message no header carried a usable date on', async () => {
        renderList(answering(pageOf([message(0, { receivedAt: null })])));

        expect((await rows())[0]?.querySelector('time')).toBeNull();
    });

    it('draws no time where the date is one no clock produced, rather than the words for an invalid one', async () => {
        renderList(answering(pageOf([message(0, { receivedAt: 'the day before yesterday' })])));

        expect((await rows())[0]?.querySelector('time')).toBeNull();
    });

    it('says the whole of a folder has been read once both its cursors are spent', async () => {
        renderList(answering(wholeFolder));

        await rows();

        expect(screen.getByText('That is the whole of this folder.')).toBeDefined();
    });
    it('reads the leading page again when the deployment says mail arrived in what it is showing', async () => {
        const deployment = deploymentSaying();
        const asked = recording(wholeFolder);

        renderList(asked.transport, { changes: deployment.changes });
        await rows();

        const before = asked.requests.length;

        act(() => {
            deployment.say({ kind: 'mail.arrived', account: 'work', folder: 'INBOX', count: 2 });
        });

        await rows();
        expect(asked.requests.length).toBe(before + 1);
    });

    it('keeps the rows a reader is looking at while the read it asked for is in flight', async () => {
        const deployment = deploymentSaying();
        let reads = 0;

        // The first read answers and the one the signal asks for never does, which is the frame the reader would see
        // a list emptied in: what they were looking at stays on the screen until something replaces it.
        renderList(
            () => {
                reads += 1;

                return reads === 1
                    ? Promise.resolve({ status: 200, body: wholeFolder, headers: {} })
                    : new Promise(() => undefined);
            },
            { changes: deployment.changes },
        );

        const drawn = (await rows()).length;

        act(() => {
            deployment.say({ kind: 'mail.arrived', account: 'work', folder: 'INBOX', count: 2 });
        });

        expect((await rows()).length).toBe(drawn);
        expect(screen.queryByText('Reading your mail…')).toBeNull();
    });

    it('reads the page on the screen again on a refresh, drawing its rows the whole time', async () => {
        const deployment = deploymentSaying();
        let reads = 0;

        renderList(
            () => {
                reads += 1;

                return reads === 1
                    ? Promise.resolve({ status: 200, body: wholeFolder, headers: {} })
                    : new Promise(() => undefined);
            },
            { changes: deployment.changes },
        );

        const drawn = (await rows()).length;

        act(() => {
            deployment.say({ kind: 'refresh' });
        });

        await waitFor(() => {
            expect(reads).toBe(2);
        });

        // The rows themselves rather than their number: a page dropped and read again would still count as many rows,
        // drawn as the skeleton of a page arriving.
        expect((await rows()).length).toBe(drawn);
        expect(row(0)).toBeDefined();
    });

    it('reads the page on the screen again when the contacts change, which every sender on it is recognized by', async () => {
        const deployment = deploymentSaying();
        let reads = 0;

        renderList(
            () => {
                reads += 1;

                return reads === 1
                    ? Promise.resolve({ status: 200, body: wholeFolder, headers: {} })
                    : new Promise(() => undefined);
            },
            { changes: deployment.changes },
        );

        const drawn = (await rows()).length;

        act(() => {
            deployment.say({ kind: 'contacts.changed' });
        });

        await waitFor(() => {
            expect(reads).toBe(2);
        });

        expect((await rows()).length).toBe(drawn);
    });

    it('keeps its rows and says nothing when a refresh is not answered', async () => {
        const deployment = deploymentSaying();
        let reads = 0;

        renderList(
            () => {
                reads += 1;

                return Promise.resolve(
                    reads === 1
                        ? { status: 200, body: wholeFolder, headers: {} }
                        : { status: 503, body: '', headers: {} },
                );
            },
            { changes: deployment.changes },
        );

        await rows();

        act(() => {
            deployment.say({ kind: 'refresh' });
        });

        await waitFor(() => {
            expect(reads).toBe(2);
        });
        await act(async () => {
            await Promise.resolve();
        });

        expect(row(0)).toBeDefined();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(reads).toBe(2);
    });

    it('reads again for mail the deployment named as changed', async () => {
        const deployment = deploymentSaying();
        const asked = recording(wholeFolder);

        renderList(asked.transport, { changes: deployment.changes });
        await rows();

        const before = asked.requests.length;

        act(() => {
            deployment.say({
                kind: 'mail.changed',
                account: 'work',
                folder: 'INBOX',
                emails: ['message-0'],
            });
        });

        await rows();
        expect(asked.requests.length).toBe(before + 1);
    });

    // A move or an archive lands mail in a folder whose list has never drawn it, and the deployment names that mail for
    // the folder it landed in once it carried it there — which is the only word the destination's list ever hears.
    it('reads again for mail the deployment named in this folder that the list has not drawn', async () => {
        const deployment = deploymentSaying();
        const asked = recording(wholeFolder);

        renderList(asked.transport, { changes: deployment.changes });
        await rows();

        const before = asked.requests.length;

        act(() => {
            deployment.say({ kind: 'mail.changed', account: 'work', folder: 'INBOX', emails: ['message-moved-here'] });
        });

        await waitFor(() => {
            expect(asked.requests.length).toBe(before + 1);
        });
    });

    // The standing rule for every list in this client: it is drawn as a skeleton once, and a change after that reaches
    // the rows it touched rather than the list. So what is asserted here is which rows carry the design's animation,
    // not that the list read something again — that is the pair of cases above.
    //
    // And the row that carries it is decided by the answer rather than by the signal. What a signal names is mail the
    // deployment wrote down, which is a different question from whether a reader would see the row differently: the
    // page it makes the list read again is what says that, one row at a time.
    it('moves only the rows a page read again draws differently', async () => {
        const deployment = deploymentSaying();
        // The same folder, answered a second time with one row's read mark moved — which is a difference a reader sees.
        const moved = pageOf([
            message(0),
            message(1, { unread: true }),
            ...Array.from({ length: rowsPerPage - 2 }, (_, at) => message(at + 2)),
        ]);
        let reads = 0;

        renderList(
            () => {
                reads += 1;

                return Promise.resolve({ status: 200, body: reads === 1 ? wholeFolder : moved, headers: {} });
            },
            { changes: deployment.changes },
        );
        await rows();

        act(() => {
            deployment.say({ kind: 'mail.changed', account: 'work', folder: 'INBOX', emails: ['message-1'] });
        });

        await waitFor(() => {
            expect([...row(1).classList]).toContain('animate-row-changed');
        });

        expect([...row(0).classList]).not.toContain('animate-row-changed');
    });

    // The defect this whole mechanism exists against: a deployment that re-derived a preview, re-counted a passage, or
    // merely wrote the record down again names the mail it touched, and a list reading the signal rather than the
    // answer washed every row of the page it was on — which is the reload a reader sees as the list reappearing.
    it('moves no row where the page it read again carries the same mail', async () => {
        const deployment = deploymentSaying();
        const asked = recording(wholeFolder);

        renderList(asked.transport, { changes: deployment.changes });
        await rows();

        const before = asked.requests.length;

        act(() => {
            deployment.say({ kind: 'mail.changed', account: 'work', folder: 'INBOX', emails: ['message-1'] });
        });

        await waitFor(() => {
            expect(asked.requests.length).toBe(before + 1);
        });
        await act(async () => {
            await Promise.resolve();
        });

        for (const drawn of await rows()) {
            expect([...drawn.classList]).not.toContain('animate-row-changed');
            expect([...drawn.classList]).not.toContain('animate-row-landing');
        }
    });

    it('lands the rows a later page brought, and none of the ones it had already drawn', async () => {
        const deployment = deploymentSaying();
        // Named past the end of the folder the first read answered, so it is a row this list has genuinely not drawn
        // before rather than one already on the page under another number.
        const arriving = [message(1000), ...Array.from({ length: rowsPerPage - 1 }, (_, at) => message(at))];
        let reads = 0;

        renderList(
            () => {
                reads += 1;

                return Promise.resolve({
                    status: 200,
                    body: reads === 1 ? wholeFolder : pageOf(arriving),
                    headers: {},
                });
            },
            { changes: deployment.changes },
        );

        await rows();

        act(() => {
            deployment.say({ kind: 'mail.arrived', account: 'work', folder: 'INBOX', count: 1 });
        });

        await waitFor(() => {
            expect([...row(1000).classList]).toContain('animate-row-landing');
        });

        expect([...row(0).classList]).not.toContain('animate-row-landing');
    });

    // A row carried out of the window is unmounted, and an unmounted row never reports its animation ending — so the
    // scroll is what has to let go of it. Without that, coming back to it draws the animation again for something that
    // changed a folder's length of scrolling ago.
    it('stops holding a row that changed once a scroll has carried it out of the list', async () => {
        const deployment = deploymentSaying();
        const moved = pageOf([
            message(0, { unread: true }),
            ...Array.from({ length: rowsPerPage - 1 }, (_, at) => message(at + 1)),
        ]);
        let reads = 0;

        renderList(
            () => {
                reads += 1;

                return Promise.resolve({ status: 200, body: reads === 1 ? wholeFolder : moved, headers: {} });
            },
            { changes: deployment.changes },
        );
        await rows();

        act(() => {
            deployment.say({ kind: 'mail.changed', account: 'work', folder: 'INBOX', emails: ['message-0'] });
        });

        await waitFor(() => {
            expect([...row(0).classList]).toContain('animate-row-changed');
        });

        const scroller = screen.getByRole('listbox', { name: 'Messages' }).parentElement;

        if (scroller === null) {
            throw new Error('The list draws no scroller around its rows.');
        }

        fireEvent.scroll(scroller, { target: { scrollTop: 40 * estimatedRowHeight } });

        expect(screen.queryByRole('option', { name: /Message 0$/ })).toBeNull();

        fireEvent.scroll(scroller, { target: { scrollTop: 0 } });

        expect([...row(0).classList]).not.toContain('animate-row-changed');
    });

    it('redraws a row from a stated flag without reading the page it is on again', async () => {
        const deployment = deploymentSaying();
        const asked = recording(pageOf([message(0), message(1)]));

        renderList(asked.transport, { changes: deployment.changes });
        await rows();

        const before = asked.requests.length;

        act(() => {
            deployment.say({
                kind: 'mail.flags.changed',
                account: 'work',
                folder: 'INBOX',
                flags: [{ email: 'message-0', isSeen: false, isFlagged: true }],
            });
        });

        const drawn = await rows();

        expect(drawn[0]?.textContent).toContain('Unread');
        expect(drawn[0]?.textContent).toContain('Flagged');
        expect(drawn[1]?.textContent).not.toContain('Unread');
        expect(asked.requests.length).toBe(before);
        expect([...row(0).classList]).toContain('animate-row-changed');
    });

    it('draws the most actionable reading on a row that carries one, without displacing the mail', async () => {
        renderList(answering(pageOf([message(0, { enrichment: derived }), message(1)])));
        await rows();

        const enriched = screen.getByRole('option', { name: /An answer is owed by Friday\.$/ });

        expect(enriched.textContent).toContain('An answer is owed by Friday.');
        expect(enriched.textContent).toContain('Writer 0');
        expect(enriched.textContent).toContain('Message 0');
    });

    it('draws an ordinary row for a message no derivation reached', async () => {
        renderList(answering(pageOf([message(0, { enrichment: derived }), message(1)])));
        await rows();

        const plain = row(1);

        expect(plain.textContent).toContain('Message 1');
        expect(plain.textContent).not.toContain('An answer is owed by Friday.');
        expect(within(plain).queryByRole('status')).toBeNull();
    });

    it('restores the plain row when the readings are turned off for the view', async () => {
        renderList(answering(pageOf([message(0, { enrichment: derived })])));
        await rows();

        openFilters();
        fireEvent.click(screen.getByRole('switch', { name: 'Show a reading on each row' }));

        const plain = row(0);

        expect(plain.textContent).not.toContain('An answer is owed by Friday.');
        expect(plain.textContent).toContain('Writer 0');
        expect(plain.textContent).toContain('Message 0');
    });

    it('keeps the switch with the view it was turned off in, so returning to the folder finds it off', async () => {
        renderList(answering(pageOf([message(0, { enrichment: derived })])));
        await rows();

        openFilters();
        fireEvent.click(screen.getByRole('switch', { name: 'Show a reading on each row' }));

        expect(rememberedListing(session.baseAddress, everything).readingsShown).toBe(false);
    });

    it('offers checking a reading from the row that carries one, and from no other row', async () => {
        renderList(answering(pageOf([message(0, { enrichment: derived }), message(1)])));
        await rows();

        fireEvent.contextMenu(screen.getByRole('option', { name: /An answer is owed by Friday\.$/ }));
        expect(screen.getByRole('menuitem', { name: 'AI summary' })).toBeTruthy();

        fireEvent.keyDown(document, { key: 'Escape' });
        fireEvent.contextMenu(row(1));

        expect(screen.queryByRole('menuitem', { name: 'AI summary' })).toBeNull();
    });

    it('reads nothing again for a change in another account than the one it is showing', async () => {
        const deployment = deploymentSaying();
        const asked = recording(wholeFolder);

        renderList(asked.transport, { scope: { kind: 'account', accountId: 'work' }, changes: deployment.changes });
        await rows();

        const before = asked.requests.length;

        act(() => {
            deployment.say({ kind: 'mail.arrived', account: 'personal', folder: 'INBOX', count: 2 });
        });

        await rows();
        expect(asked.requests.length).toBe(before);
    });
});

// A folder whose first message a model judged phishing, beside two that nothing judged.
const phishingFirst = pageOf([
    message(0, {
        spam: {
            verdict: 'Spam',
            decidedBy: 'Model',
            spamSubcategory: 'Phishing',
            spamSubcategoryNamedBy: 'Model',
            phishingRequest: 'Credentials',
            impersonatedParty: 'OnlineService',
        },
    }),
    message(1),
    message(2),
]);

/** The phishing row, the first the list draws. */
async function phishingRow(): Promise<HTMLElement> {
    const [first] = await rows();

    if (first === undefined) {
        throw new Error('The list drew no rows.');
    }

    return first;
}

// The Spam folder is told apart two ways — a scope naming the role, and a folder the acts know to be that role — and
// each reaches it by its own path, so each is proven rather than one standing for both.
describe('MessageList, holding a message judged spam', () => {
    it.each<[string, Partial<Drawn>]>([
        ['the Spam folder of every account', { scope: { kind: 'role', role: 'Junk' } }],
        [
            "one account's Spam folder",
            {
                scope: { kind: 'folder', accountId: 'work', folderId: 'Spam' },
                acts: { ...nothingActed, folderRoleOf: () => 'Junk' },
            },
        ],
    ])('keeps the row in its shape and names its kind in %s', async (_, drawn) => {
        renderList(answering(phishingFirst), drawn);

        const spam = await phishingRow();

        expect(within(spam).getByText('Phishing')).toBeDefined();
        expect(within(spam).getByText('Message 0')).toBeDefined();
        expect(spam.textContent).not.toMatch(/^Spam:/u);
    });

    it.each<[string, MailScope]>([
        ['the Inbox', { kind: 'role', role: 'Inbox' }],
        ['every account at once', everything],
    ])('folds the row to one line naming the verdict in %s', async (_, scope) => {
        renderList(answering(phishingFirst), { scope });

        const spam = await phishingRow();

        expect(spam.textContent).toMatch(/^Spam: Phishing, judged by a model\.Writer 0/u);
        expect(within(spam).queryByText('Phishing')).toBeNull();
    });
});

// What a finger carrying a row aside reaches. The gesture itself — the threshold, the cancellation, the suppression —
// belongs to the row and is proven there; what is proven here is that the list hands the row the two acts it already
// performs from the same row's menu, rather than a second way of archiving mail.
describe('MessageList, under a finger carried across a row', () => {
    // The places the list has drawn, which is what every act names and which a list under no provider holds none of.
    const listed = {
        ...nothingListed,
        placeOf: (id: string) => ({
            storedEmailId: id,
            account: 'work',
            folder: 'INBOX',
            unread: false,
            flagged: false,
            spam: null,
        }),
    };

    function listWithPlaces(drawn: Partial<Drawn> = {}, transport = answering(wholeFolder)): RenderResult {
        return render(<ListedMailContext value={listed}>{listUnder(transport, drawn)}</ListedMailContext>);
    }

    /** A finger landing on the row, travelling far enough to have asked, and lifting there. */
    function carry(swiped: HTMLElement, across: number): void {
        const landed = { pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 0 };
        const travelled = { pointerId: 1, pointerType: 'touch', clientX: across, clientY: 0 };

        fireEvent.pointerDown(swiped, landed);
        fireEvent.pointerMove(swiped, travelled);
        fireEvent.pointerUp(swiped, travelled);
    }

    it('files the message away when the finger goes right, through the act every other surface performs', async () => {
        const performed = vi.fn();

        listWithPlaces({ acts: { ...nothingActed, refusalOf: () => null, perform: performed } });
        await rows();

        carry(row(0), swipeDistance);

        expect(performed).toHaveBeenCalledWith('archive', [
            { storedEmailId: 'message-0', account: 'work', folder: 'INBOX', unread: false, flagged: false, spam: null },
        ]);
    });

    it('opens the message and starts an answer to it when the finger goes left', async () => {
        listWithPlaces();
        await rows();

        carry(row(0), -swipeDistance);

        expect(composing.compose).toHaveBeenCalledWith({
            kind: 'answer',
            answers: 'senderOnly',
            storedEmailId: 'message-0',
        });

        expect(carried().selection).toBe('message-0');
    });

    // The composer is shared by every test in the file, so what it recorded before this one is let go of first.
    it('says why spam cannot be answered rather than opening it or starting an answer when the finger goes left', async () => {
        vi.mocked(composing.compose).mockClear();
        listWithPlaces({}, answering(phishingFirst));

        carry(await phishingRow(), -swipeDistance);

        expect(await screen.findByText('Spam cannot be answered. Mark it not spam first.')).toBeDefined();
        expect(composing.compose).not.toHaveBeenCalled();
        expect(carried().selection).toBeNull();
    });

    it('files nothing away where the deployment refuses to, the row springing back instead', async () => {
        const performed = vi.fn();

        listWithPlaces({ acts: { ...nothingActed, refusalOf: () => 'noArchiveFolder', perform: performed } });
        await rows();

        carry(row(0), swipeDistance);

        expect(performed).not.toHaveBeenCalled();
    });
});

// What the deployment answers about the one message a row's sender details are asked for.
const explainedMessage = JSON.stringify({
    ...newsletterMessage,
    ...messageSenderEvidence('unrecognized'),
    storedEmailId: 'message-1',
});

// The row menu's header says what the row draws, so a folded spam row — which draws no External chip — names none.
describe('MessageList, the External chip in the row menu', () => {
    const chipInHeader = /- External - not signed by Nordwind$/;

    function renderMarking(): void {
        render(
            <ExternalMarkingContext value={{ accounts: new Set([work.id]), organization: 'Nordwind' }}>
                {listUnder(answering(phishingFirst))}
            </ExternalMarkingContext>,
        );
    }

    it('names the chip in the header of a received row that draws it', async () => {
        renderMarking();

        // Named by its subject and then by the chip's reason, which the row says last.
        const [, received] = await rows();

        if (received === undefined) {
            throw new Error('The list drew no second row.');
        }

        fireEvent.contextMenu(received);

        expect(await screen.findByText(chipInHeader)).toBeDefined();
    });

    it('names no chip in the header of a spam row folded to one line', async () => {
        renderMarking();

        fireEvent.contextMenu(await phishingRow());

        expect(await screen.findByRole('menuitem', { name: 'Select messages' })).toBeDefined();
        expect(screen.queryByText(chipInHeader)).toBeNull();
    });
});

function explaining(page: string): { transport: MailFathomTransport; requests: ClientRequest[] } {
    const requests: ClientRequest[] = [];

    return {
        requests,
        transport: (request) => {
            requests.push(request);

            return Promise.resolve({
                status: 200,
                body: request.path.includes('/messages/') ? explainedMessage : page,
                headers: {},
            });
        },
    };
}

describe('MessageList, the sender mark', () => {
    it('opens a sender’s details from the row’s menu, reading the message they explain and opening nothing', async () => {
        const { transport, requests } = explaining(wholeFolder);

        renderList(transport);

        await rows();
        chooseFromMenu(row(1), 'Sender details');

        expect(await screen.findByRole('heading', { name: 'Sender not recognized' })).toBeDefined();
        expect(requests.map((asked) => asked.path)).toContain(
            'https://mail.example.invalid/api/client/messages/message-1',
        );
        expect(carried().selection).toBeNull();
    });

    it.each(['Sent', 'Drafts'] as const)(
        'marks no sender and offers no sender details in %s, where a row stands for what was sent',
        async (role) => {
            renderList(answering(wholeFolder), { acts: { ...nothingActed, folderRoleOf: () => role } });

            await rows();
            fireEvent.contextMenu(row(1));

            expect(await screen.findByRole('menuitem', { name: 'Select messages' })).toBeDefined();
            expect(screen.queryByRole('menuitem', { name: 'Sender details' })).toBeNull();
            expect(screen.queryByText('Sender not recognized')).toBeNull();
        },
    );
});
