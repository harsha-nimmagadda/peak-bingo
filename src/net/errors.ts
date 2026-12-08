export type NetErrorKind = 'unreachable' | 'unknown-code' | 'failed' | 'rejected' | 'version';

export class NetError extends Error {
  constructor(
    public kind: NetErrorKind,
    message?: string,
  ) {
    super(message ?? describeNetError(kind));
  }
}

export function describeNetError(kind: NetErrorKind): string {
  switch (kind) {
    case 'unknown-code':
      return 'No game found with that code. Check the code, and make sure the host still has the game open.';
    case 'unreachable':
      return "Couldn't reach the matchmaking server (PeerJS). Check your internet connection and try again.";
    case 'failed':
      return "Couldn't connect to the host. Some networks (corporate Wi-Fi, some mobile carriers) block direct peer-to-peer connections. Try a different network.";
    case 'rejected':
      return 'The host did not let you in.';
    case 'version':
      return 'The host is running a different version of the game.';
  }
}
