import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { TranslateModule } from '@ngx-translate/core';
import { InputModule } from 'src/app/modules/input/input.module';

import { MatDialogModule } from '@angular/material/dialog';
import { AddDomainDialogComponent } from './add-domain-dialog.component';

@NgModule({
  declarations: [AddDomainDialogComponent],
  imports: [CommonModule, TranslateModule, MatButtonModule, MatCheckboxModule, InputModule, MatDialogModule, FormsModule],
})
export class AddDomainDialogModule {}
