import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateBanner } from './UpdateBanner';

function serverHas(build: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ build }), { status: 200 })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('UpdateBanner', () => {
  it('offers a reload when the server has a newer build', async () => {
    serverHas('new');
    render(<UpdateBanner current="old" enabled />);
    expect(await screen.findByText(/new version of TicketManager/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/version.json', { cache: 'no-store' });
  });

  it('stays hidden when the build is the same', async () => {
    serverHas('same');
    render(<UpdateBanner current="same" enabled />);
    await act(async () => {});
    expect(screen.queryByText(/new version/)).not.toBeInTheDocument();
  });

  it('checks again when the app comes back to the front', async () => {
    serverHas('same');
    render(<UpdateBanner current="same" enabled />);
    await act(async () => {});
    serverHas('newer');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByText(/new version/)).toBeInTheDocument();
  });

  it('does nothing in development', async () => {
    serverHas('new');
    render(<UpdateBanner current="old" enabled={false} />);
    await act(async () => {});
    expect(fetch).not.toHaveBeenCalled();
  });
});
