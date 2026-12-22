import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { OIDCAppType } from 'src/app/proto/generated/zitadel/app_pb';

@Component({
  selector: 'cnsl-app-card',
  templateUrl: './app-card.component.html',
  styleUrls: ['./app-card.component.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: false,
})
export class AppCardComponent {
  @Input() public outline: boolean = false;
  @Input() public type: OIDCAppType | 'SAML' | undefined = undefined;
  @Input() public isApiApp: boolean = false;
  public OIDCAppType: any = OIDCAppType;
}
