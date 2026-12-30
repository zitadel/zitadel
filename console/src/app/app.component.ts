import { BreakpointObserver } from '@angular/cdk/layout';
import { OverlayContainer } from '@angular/cdk/overlay';
import { ViewportScroller } from '@angular/common';
import {
  Component,
  DestroyRef,
  HostBinding,
  HostListener,
  Inject,
  ViewChild,
  DOCUMENT,
  ChangeDetectionStrategy,
} from '@angular/core';
import { MatIconRegistry } from '@angular/material/icon';
import { MatDrawer } from '@angular/material/sidenav';
import { DomSanitizer } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterOutlet } from '@angular/router';
import { LangChangeEvent, TranslateService } from '@ngx-translate/core';
import { combineLatest, EMPTY, from, Observable, of } from 'rxjs';
import { distinctUntilChanged, filter, map, startWith, switchMap, tap } from 'rxjs/operators';

import { accountCard, adminLineAnimation, navAnimations, routeAnimations, toolbarAnimation } from './animations';
import { PrivacyPolicy } from './proto/generated/zitadel/policy_pb';
import { AuthenticationService } from './services/authentication.service';
import { GrpcAuthService } from './services/grpc-auth.service';
import { KeyboardShortcutsService } from './services/keyboard-shortcuts/keyboard-shortcuts.service';
import { ManagementService } from './services/mgmt.service';
import { ThemeService } from './services/theme.service';
import { UpdateService } from './services/update.service';
import { fallbackLanguage, supportedLanguages, supportedLanguagesRegexp } from './utils/language';
import { PosthogService } from './services/posthog.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NewOrganizationService } from './services/new-organization.service';
import { NewAuthService } from './services/new-auth.service';

@Component({
  selector: 'cnsl-root',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
  animations: [toolbarAnimation, ...navAnimations, accountCard, routeAnimations, adminLineAnimation],
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: false,
})
export class AppComponent {
  @ViewChild('drawer') public drawer!: MatDrawer;
  public isHandset$: Observable<boolean> = this.breakpointObserver.observe('(max-width: 599px)').pipe(
    map((result) => {
      return result.matches;
    }),
  );
  @HostBinding('class') public componentCssClass: string = 'dark-theme';

  public yoffset: number = 0;
  @HostListener('window:scroll') onScroll(): void {
    this.yoffset = this.viewPortScroller.getScrollPosition()[1];
  }
  public showAccount: boolean = false;
  public isDarkTheme: Observable<boolean> = of(true);

  public showProjectSection: boolean = false;
  public activeOrganizationQuery = this.newOrganizationService.activeOrganizationQuery();

  public language: string = 'en';
  public privacyPolicy!: PrivacyPolicy.AsObject;
  constructor(
    @Inject('windowObject') public window: Window,
    public viewPortScroller: ViewportScroller,
    public translate: TranslateService,
    public authenticationService: AuthenticationService,
    public authService: GrpcAuthService,
    private breakpointObserver: BreakpointObserver,
    public overlayContainer: OverlayContainer,
    private themeService: ThemeService,
    public mgmtService: ManagementService,
    public matIconRegistry: MatIconRegistry,
    public domSanitizer: DomSanitizer,
    private router: Router,
    update: UpdateService,
    keyboardShortcuts: KeyboardShortcutsService,
    private activatedRoute: ActivatedRoute,
    @Inject(DOCUMENT) private document: Document,
    private posthog: PosthogService,
    private readonly destroyRef: DestroyRef,
    private readonly newOrganizationService: NewOrganizationService,
    private readonly newAuthService: NewAuthService,
  ) {
    console.log(
      '%cWait!',
      'text-shadow: -1px 0 black, 0 1px black, 1px 0 black, 0 -1px black; color: #5469D4; font-size: 50px',
    );
    console.log(
      '%cInserting something here could give attackers access to your zitadel account.',
      'color: red; font-size: 18px',
    );
    console.log(
      "%cIf you don't know exactly what you're doing, close the window and stay on the safe side",
      'font-size: 16px',
    );
    console.log('%cIf you know exactly what you are doing, you should work for us', 'font-size: 16px');
    this.setLanguage();

    this.matIconRegistry.addSvgIcon(
      'mdi_account_check_outline',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/account-check-outline.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_account_cancel',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/account-cancel-outline.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_light_on',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/lightbulb-on-outline.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_content_copy',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/content-copy.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_light_off',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/lightbulb-off-outline.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'usb',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/usb-flash-drive-outline.svg'),
    );

    this.matIconRegistry.addSvgIcon('mdi_radar', this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/radar.svg'));

    this.matIconRegistry.addSvgIcon(
      'mdi_lock_question',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/lock-question.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_textbox_password',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/textbox-password.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_lock_reset',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/lock-reset.svg'),
    );

    this.matIconRegistry.addSvgIcon('mdi_broom', this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/broom.svg'));

    this.matIconRegistry.addSvgIcon(
      'mdi_pin_outline',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/pin-outline.svg'),
    );

    this.matIconRegistry.addSvgIcon('mdi_pin', this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/pin.svg'));

    this.matIconRegistry.addSvgIcon(
      'mdi_format-letter-case-lower',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/format-letter-case-lower.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_format-letter-case-upper',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/format-letter-case-upper.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_counter',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/counter.svg'),
    );

    this.matIconRegistry.addSvgIcon('mdi_openid', this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/openid.svg'));

    this.matIconRegistry.addSvgIcon('mdi_jwt', this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/jwt.svg'));

    this.matIconRegistry.addSvgIcon('mdi_smtp', this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/mail.svg'));

    this.matIconRegistry.addSvgIcon('mdi_symbol', this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/symbol.svg'));

    this.matIconRegistry.addSvgIcon(
      'mdi_shield_alert',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/shield-alert.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_shield_check',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/shield-check.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_arrow_expand',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/arrow-expand.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_numeric',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/numeric.svg'),
    );

    this.matIconRegistry.addSvgIcon('mdi_api', this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/api.svg'));

    this.matIconRegistry.addSvgIcon(
      'mdi_arrow_right_bottom',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/arrow-right-bottom.svg'),
    );

    this.matIconRegistry.addSvgIcon(
      'mdi_arrow_decision',
      this.domSanitizer.bypassSecurityTrustResourceUrl('assets/mdi/arrow-decision-outline.svg'),
    );

    // the active org is (re)set by many components, so only (re)load the project counts if it actually changed.
    // The permissions need to be subscribed right away, since they're only loaded on a change of the active org.
    combineLatest([
      this.authService.activeOrgChanged.pipe(
        map((org) => org?.id),
        filter(Boolean),
        distinctUntilChanged(),
        // don't show the counts of the previous org
        tap(() => this.mgmtService.setProjectCounts(0, 0)),
      ),
      this.authService.isAllowed(['project.read']),
    ])
      .pipe(
        distinctUntilChanged(([orgA, allowedA], [orgB, allowedB]) => orgA === orgB && allowedA === allowedB),
        // switching the org (or losing the permission) drops the pending counts of the previous org
        switchMap(([, allowed]) => (allowed ? from(this.mgmtService.getProjectCounts()) : EMPTY)),
        takeUntilDestroyed(),
      )
      .subscribe(({ owned, granted }) => this.mgmtService.setProjectCounts(owned, granted));

    this.activatedRoute.queryParamMap
      .pipe(
        map((params) => params.get('org')),
        filter(Boolean),
        takeUntilDestroyed(),
      )
      .subscribe((orgId) => this.authService.getActiveOrg(orgId));

    this.authenticationService.authenticationChanged
      .pipe(
        filter(Boolean),
        switchMap(() => this.authService.getActiveOrg()),
        takeUntilDestroyed(),
      )
      .subscribe({
        next: async (org) => {
          if (!org) {
            return this.router.navigate(['/users/me']);
          }
          return true;
        },
        error: async (err) => {
          console.error(err);
          return this.router.navigate(['/users/me']);
        },
      });

    this.isDarkTheme = this.themeService.isDarkTheme;
    this.isDarkTheme.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((dark) => {
      const theme = dark ? 'dark-theme' : 'light-theme';
      this.onSetTheme(theme);
      this.setFavicon(theme);
    });

    this.translate.onLangChange.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((language: LangChangeEvent) => {
      this.document.documentElement.lang = language.lang;
      this.document.title = this.translate.instant('APP_NAME') + ' • ' + this.translate.instant('CONSOLE_TITLE');
    });
  }

  //   private startIntroWorkflow(): void {
  //     setTimeout(() => {
  //       const cb = () => {
  //         this.storageService.setItem('intro-dismissed', true, StorageLocation.local);
  //       };
  //       const dismissed = this.storageService.getItem('intro-dismissed', StorageLocation.local);
  //       if (!dismissed) {
  //         this.workflowService.startWorkflow(IntroWorkflowOverlays, cb);
  //       }
  //     }, 1000);
  //   }

  public prepareRoute(outlet: RouterOutlet): boolean {
    return outlet && outlet.activatedRouteData && outlet.activatedRouteData['animation'];
  }

  public onSetTheme(theme: string): void {
    localStorage.setItem('theme', theme);
    this.overlayContainer.getContainerElement().classList.remove(theme === 'dark-theme' ? 'light-theme' : 'dark-theme');
    this.overlayContainer.getContainerElement().classList.add(theme);
    this.componentCssClass = theme;
  }

  public changedOrg(): void {
    // Reference: https://stackoverflow.com/a/58114797
    const currentUrl = this.router.url;
    this.router.navigateByUrl('/', { skipLocationChange: true }).then(() => {
      // We use navigateByUrl as our urls may have queryParams
      this.router.navigateByUrl(currentUrl).then();
    });
  }

  private setLanguage(): void {
    this.translate.addLangs(supportedLanguages);
    this.translate.setDefaultLang(fallbackLanguage);

    this.authService.user.pipe(filter(Boolean), takeUntilDestroyed(this.destroyRef)).subscribe((userprofile) => {
      const cropped = navigator.language.split('-')[0] ?? fallbackLanguage;
      const fallbackLang = cropped.match(supportedLanguagesRegexp) ? cropped : fallbackLanguage;

      const lang = userprofile?.human?.profile?.preferredLanguage.match(supportedLanguagesRegexp)
        ? userprofile.human.profile?.preferredLanguage
        : fallbackLang;
      this.translate.use(lang);
      this.document.documentElement.lang = lang;
    });
  }

  private setFavicon(theme: string): void {
    this.authService.labelpolicy$.pipe(startWith(undefined), takeUntilDestroyed(this.destroyRef)).subscribe((lP) => {
      if (theme === 'dark-theme' && lP?.iconUrlDark) {
        // Check if asset url is stable, maybe it was deleted but still wasn't applied
        fetch(lP.iconUrlDark).then((response) => {
          if (response.ok) {
            this.document.getElementById('appFavicon')?.setAttribute('href', lP.iconUrlDark);
          }
        });
      } else if (theme === 'light-theme' && lP?.iconUrl) {
        // Check if asset url is stable, maybe it was deleted but still wasn't applied
        fetch(lP.iconUrl).then((response) => {
          if (response.ok) {
            this.document.getElementById('appFavicon')?.setAttribute('href', lP.iconUrl);
          }
        });
      } else {
        // Default Zitadel favicon
        this.document.getElementById('appFavicon')?.setAttribute('href', 'favicon.ico');
      }
    });
  }
}
