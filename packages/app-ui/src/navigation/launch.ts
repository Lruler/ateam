/** Owned by App, outside the keyed authenticated subtree. A launch deep link
 * belongs only to the first committed navigation session, even if profile setup
 * delays mounting it. Later logins never inherit the previous session's URL. */
export class NavigationLaunch {
  private consumed = false;

  constructor(
    private readonly url: string,
    readonly home = "/chat",
  ) {}

  get initialUrl() {
    return this.consumed || !this.url || this.url === "/" ? this.home : this.url;
  }

  consume() {
    this.consumed = true;
  }
}
