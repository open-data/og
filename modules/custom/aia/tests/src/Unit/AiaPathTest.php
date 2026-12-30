<?php

declare(strict_types=1);

namespace Drupal\Tests\aia\Unit;

use Drupal\aia\AiaPath;
use PHPUnit\Framework\TestCase;

/**
 * Verifies path-based AIA language and uncached export responses.
 */
final class AiaPathTest extends TestCase {

  /**
   * English /aia is the default; French is only /eia.
   */
  public function testPathLanguageDefaultsToEnglish(): void {
    self::assertSame('en', AiaPath::langcodeFromPath('/aia'));
    self::assertSame('en', AiaPath::langcodeFromPath('/aia/results'));
    self::assertSame('en', AiaPath::langcodeFromPath('/en/aia'));
    self::assertSame('fr', AiaPath::langcodeFromPath('/eia'));
    self::assertSame('fr', AiaPath::langcodeFromPath('/fr/eia/results'));
    self::assertSame('en', AiaPath::langcodeFromPath('/fr'));
    self::assertFalse(AiaPath::isFrenchPath('/aia'));
  }

  /**
   * Session-backed downloads must not be cached.
   */
  public function testExportResponsesAreUncached(): void {
    $root = dirname(__DIR__, 3);
    $export = (string) file_get_contents($root . '/src/Controller/AssessmentFileController.php');
    $pdf = (string) file_get_contents($root . '/src/Controller/PdfController.php');
    $form = (string) file_get_contents($root . '/src/Form/AiaAssessmentForm.php');
    $js = (string) file_get_contents($root . '/js/aia.js');

    self::assertStringContainsString('setCacheMaxAge(0)', $export);
    self::assertStringContainsString('setCacheMaxAge(0)', $pdf);
    self::assertStringContainsString('setCacheMaxAge(0)', $form);
    self::assertStringNotContainsString('[data-aia-result-export], [data-aia-result-navigation]', $js);
  }

}
